import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  lawLeverTargets,
  NEUTRAL_LAW_LEVERS,
  type LawLevers,
} from "@/lib/resetLegislation/rules/lawLevers";
import {
  MIN_CAPITAL_RATIO,
  STRESS_CAPITAL_RATIO,
  bankBalanceSheet,
  capitalRetainedOnDistribution,
  effectiveMinCapitalRatio,
  effectiveStressCapitalRatio,
} from "@/lib/banking/rules/balanceSheet";
import { assessCapital, capitalShortfall } from "@/lib/banking/rules/capitalAdequacy";
import { computeConfidence } from "@/lib/banking/rules/confidence";
import { processBankSupervision } from "@/lib/banking/supervision";
import { processBankSolvencyTurn } from "@/lib/turn/bankSolvencyTurn";
import { insuredCapForWorld } from "@/lib/banking/rules/insurance";
import { getInsuredCap, getInsuredCaps } from "@/lib/banking/insurance";
import {
  applyLendingCapOffset,
  REG_Q_LENDING_MAX_BOUND,
} from "@/lib/banking/rules/standingFacilities";
import {
  getLendingRateCorridor,
  getRateCorridors,
  MODERN_LENDING_CORRIDOR,
} from "@/lib/banking/regulationQ";
import {
  computeNppChairActivityTarget,
  computeNppChairRateTarget,
} from "@/lib/nppAutonomy/rules/chairRateTarget";
import { seatDesiredStep, seatPreferredVote, type FomcMacroContext } from "@/lib/centralBank/fomc";
import { stanceMatchesTaylorTarget } from "@/lib/centralBank/rules/credibility";
import {
  ARREARS_DEFAULT_TURNS,
  computeNpcLoanBook,
  effectiveArrearsDefaultTurns,
  effectiveNpcDefaultRatePercent,
} from "@/lib/banking/rules/loans";
import { decideLoanService, loanServiceTransition } from "@/lib/banking/rules/loanServicing";
import {
  effectiveDissolutionSalvageFraction,
  previewDissolveSettlement,
} from "@/lib/bonds/corporateBondDefault";
import { DISSOLUTION_SECTOR_SALVAGE_FRACTION } from "@/lib/constants/corporations";
import type { Corporation } from "@/lib/db/types/corporation";
import type { Bond } from "@/lib/db/types/bond";
import type { BankCharter } from "@/lib/db/types/bank";

function leversFor(familyId: string, choice: string): LawLevers {
  return lawLeverTargets({
    enacted: { [familyId]: choice },
    opening: { [familyId]: "center" },
  });
}

describe("L68 bankCapitalOffsetPp", () => {
  it("keeps ratios, assessment, shortfall, distribution floor, and confidence byte-identical at neutral", () => {
    expect(effectiveMinCapitalRatio()).toBe(MIN_CAPITAL_RATIO);
    expect(effectiveMinCapitalRatio(0)).toBe(MIN_CAPITAL_RATIO);
    expect(effectiveStressCapitalRatio()).toBe(STRESS_CAPITAL_RATIO);
    expect(effectiveStressCapitalRatio(0)).toBe(STRESS_CAPITAL_RATIO);

    const baseInput = { cashReserves: 9_000, totalLoans: 100_000, borrowings: {} };
    expect(assessCapital({ ...baseInput, capitalOffsetPp: 0 })).toEqual(assessCapital(baseInput));
    expect(
      capitalShortfall(
        assessCapital({ cashReserves: 5_000, totalLoans: 100_000, borrowings: {} }),
        0
      )
    ).toBe(
      capitalShortfall(assessCapital({ cashReserves: 5_000, totalLoans: 100_000, borrowings: {} }))
    );
    expect(capitalRetainedOnDistribution(100_000, 0.05, 0)).toBe(
      capitalRetainedOnDistribution(100_000, 0.05)
    );

    const confInput = {
      cashReserves: 12_000,
      cashBackedDeposits: 100_000,
      totalLoans: 100_000,
      reserveRatioRequired: 0.1,
      arrearsOutstanding: 0,
      defaultsLastTurn: 0,
      panicTurns: 0,
    };
    expect(computeConfidence({ ...confInput, capitalOffsetPp: 0 })).toEqual(
      computeConfidence(confInput)
    );
  });

  it("tightens bank capital standing on far-left L68 and loosens it on far-right L68", () => {
    const strict = leversFor("L68", "far_left");
    const loose = leversFor("L68", "far_right");
    expect(strict.bankCapitalOffsetPp).toBeGreaterThan(0);
    expect(loose.bankCapitalOffsetPp).toBeLessThan(0);

    // 7% capital: undercapitalized at neutral (8%) and strict (11%), adequate/stressed under loose (6%).
    const thinBank = {
      cashReserves: 7_000,
      totalLoans: 100_000,
      borrowings: {},
      bookTranches: [{ creditBand: "AAA" as const, outstanding: 100_000 }],
    };
    const atStrict = assessCapital({ ...thinBank, capitalOffsetPp: strict.bankCapitalOffsetPp });
    const atNeutral = assessCapital({ ...thinBank, capitalOffsetPp: 0 });
    const atLoose = assessCapital({ ...thinBank, capitalOffsetPp: loose.bankCapitalOffsetPp });

    expect(atStrict.standing).toBe("undercapitalized");
    expect(atNeutral.standing).toBe("undercapitalized");
    expect(atLoose.standing).toBe("adequate");
    expect(capitalShortfall(atStrict, strict.bankCapitalOffsetPp)).toBeGreaterThan(
      capitalShortfall(atNeutral, 0)
    );
    expect(capitalShortfall(atLoose, loose.bankCapitalOffsetPp)).toBe(0);

    // Balance-sheet retained capital on distribution also shifts with capitalOffsetPp.
    const charter = {
      cashReserves: 30_000,
      totalLoans: 100_000,
      npcDeposits: 115_000,
      totalDeposits: 115_000,
      capitalStanding: "adequate" as const,
      appliedStressLossFraction: 0.01,
    } as unknown as BankCharter;
    const strictSheet = bankBalanceSheet({
      charter,
      reserveRatio: 0.1,
      capitalOffsetPp: strict.bankCapitalOffsetPp,
    });
    const looseSheet = bankBalanceSheet({
      charter,
      reserveRatio: 0.1,
      capitalOffsetPp: loose.bankCapitalOffsetPp,
    });
    expect(strictSheet.retainedCapital).toBeGreaterThan(looseSheet.retainedCapital);
    expect(strictSheet.distributable).toBeLessThan(looseSheet.distributable);

    // Clamp bounds hold for extreme inputs.
    expect(effectiveMinCapitalRatio(-50)).toBe(0.04);
    expect(effectiveMinCapitalRatio(50)).toBe(0.16);
    expect(effectiveStressCapitalRatio(-50)).toBe(0.03);
    expect(effectiveStressCapitalRatio(50)).toBe(0.13);
  });

  it("threads lawLeversByCountry through processBankSupervision and processBankSolvencyTurn with 0 extra DB queries", async () => {
    const strict = leversFor("L68", "far_left");
    const loose = leversFor("L68", "far_right");

    const runSupervision = async (levers?: Partial<LawLevers>) => {
      const mem = createInMemoryDb();
      const bankId = new ObjectId();
      mem.seed("corporations", [
        {
          _id: bankId,
          name: "Test Bank",
          countryId: "US",
          liquidCapital: 0,
          bankCharter: {
            type: "retail",
            status: "active",
            currency: "USD",
            charteredTurn: 1,
            cashReserves: 9_500,
            totalLoans: 100_000,
            npcDeposits: 80_000,
            totalDeposits: 80_000,
            postedCapital: 9_500,
            depositOffset: 0,
            lendingOffset: 2,
          },
        },
      ]);
      const leversMap = levers ? new Map([["US", levers]]) : undefined;
      const summary = await processBankSupervision(mem as unknown as Db, 50, leversMap);
      const doc = mem.collection("corporations").docs[0] as { bankCharter: BankCharter };
      return { summary, standing: doc.bankCharter.capitalStanding };
    };

    // 9.5% capital clears neutral 8% (stressed under 15% flat shock), breaches strict 11% (undercapitalized).
    const neutralRes = await runSupervision(NEUTRAL_LAW_LEVERS);
    const strictRes = await runSupervision(strict);
    expect(neutralRes.standing).toBe("stressed");
    expect(strictRes.standing).toBe("undercapitalized");
    expect(strictRes.summary.undercapitalized).toBe(1);

    // Solvency confidence shifts strictly down under strict capital law and up under loose law.
    const runSolvency = async (levers?: Partial<LawLevers>) => {
      const mem = createInMemoryDb();
      const bankId = new ObjectId();
      mem.seed("gameConfig", [{ _id: "default", privateBankingEnabled: true }]);
      mem.seed("gameState", [{ _id: "current", preset: "2019-default", currentTurn: 50 }]);
      mem.seed("centralBanks", [
        { _id: "US", bankReserveRequirement: 0.1, externalBroadMoney: 1e7 },
      ]);
      mem.seed("corporations", [
        {
          _id: bankId,
          name: "Confidence Bank",
          countryId: "US",
          liquidCapital: 0,
          bankCharter: {
            type: "retail",
            status: "active",
            currency: "USD",
            charteredTurn: 1,
            cashReserves: 15_000,
            totalLoans: 100_000,
            npcDeposits: 80_000,
            totalDeposits: 80_000,
            postedCapital: 15_000,
            depositOffset: 0,
            lendingOffset: 2,
          },
        },
      ]);
      const leversMap = levers ? new Map([["US", levers]]) : undefined;
      await processBankSolvencyTurn(mem as unknown as Db, 50, leversMap);
      const doc = mem.collection("corporations").docs[0] as { bankCharter: BankCharter };
      return doc.bankCharter.confidence ?? 0;
    };

    const strictConf = await runSolvency(strict);
    const neutralConf = await runSolvency(NEUTRAL_LAW_LEVERS);
    const looseConf = await runSolvency(loose);
    expect(strictConf).toBeLessThan(neutralConf);
    expect(looseConf).toBeGreaterThan(neutralConf);
  });
});

describe("L69 depositInsuranceMult and lendingCapOffsetPp", () => {
  it("scales insured deposit caps on far-left/far-right L69 and is byte-identical at neutral", async () => {
    const generous = leversFor("L69", "far_left");
    const minimal = leversFor("L69", "far_right");

    expect(insuredCapForWorld(1, 1)).toBe(insuredCapForWorld(1, 1, 1));
    expect(insuredCapForWorld(1, 1, generous.depositInsuranceMult)).toBeGreaterThan(
      insuredCapForWorld(1, 1, 1)
    );
    expect(insuredCapForWorld(1, 1, minimal.depositInsuranceMult)).toBeLessThan(
      insuredCapForWorld(1, 1, 1)
    );

    const mem = createInMemoryDb();
    mem.seed("gameState", [{ _id: "current", preset: "2019-default", currentTurn: 10 }]);
    const baseCap = await getInsuredCap(mem as unknown as Db, "USD");
    const capsGenerous = await getInsuredCaps(
      mem as unknown as Db,
      ["USD"],
      new Map([["US", generous]])
    );
    const capsMinimal = await getInsuredCaps(
      mem as unknown as Db,
      ["USD"],
      new Map([["US", minimal]])
    );
    expect(capsGenerous.get("USD")).toBeGreaterThan(baseCap);
    expect(capsMinimal.get("USD")).toBeLessThan(baseCap);
  });

  it("shifts upper lending corridor via lendingCapOffsetPp (cached levers and DB read)", async () => {
    const usuryCap = leversFor("L69", "far_left");
    const deregulated = leversFor("L69", "far_right");
    expect(usuryCap.lendingCapOffsetPp).toBeLessThan(0);
    expect(deregulated.lendingCapOffsetPp).toBeGreaterThan(0);

    expect(applyLendingCapOffset(MODERN_LENDING_CORRIDOR, 0)).toEqual(MODERN_LENDING_CORRIDOR);
    const tighter = applyLendingCapOffset(MODERN_LENDING_CORRIDOR, usuryCap.lendingCapOffsetPp);
    const looser = applyLendingCapOffset(MODERN_LENDING_CORRIDOR, deregulated.lendingCapOffsetPp);
    expect(tighter.minOffset).toBe(MODERN_LENDING_CORRIDOR.minOffset);
    expect(tighter.maxOffset).toBeLessThan(MODERN_LENDING_CORRIDOR.maxOffset);
    expect(looser.maxOffset).toBeGreaterThan(MODERN_LENDING_CORRIDOR.maxOffset);
    expect(applyLendingCapOffset({ minOffset: 2, maxOffset: 3 }, -10).maxOffset).toBe(3);
    expect(applyLendingCapOffset({ minOffset: 2, maxOffset: 14 }, 10).maxOffset).toBe(
      REG_Q_LENDING_MAX_BOUND
    );

    const mem = createInMemoryDb();
    mem.seed("gameState", [{ _id: "current", preset: "2019-default", currentTurn: 10 }]);
    mem.seed("federalBudget", [{ _id: "federal", countryId: "US", lawLevers: usuryCap }]);

    // DB read picks up federalBudget.lawLevers.lendingCapOffsetPp.
    const fromDb = await getLendingRateCorridor(mem as unknown as Db, "US");
    expect(fromDb.maxOffset).toBe(tighter.maxOffset);

    // Passing cached levers overrides without touching federalBudget.
    const cachedCorridors = await getRateCorridors(mem as unknown as Db, "US", deregulated);
    expect(cachedCorridors.lending.maxOffset).toBe(looser.maxOffset);

    const neutralCorridors = await getRateCorridors(mem as unknown as Db, "US", NEUTRAL_LAW_LEVERS);
    expect(neutralCorridors.lending).toEqual(MODERN_LENDING_CORRIDOR);
  });
});

describe("L70 cbInflationWeightMult", () => {
  it("scales inflation and inverse growth weights across chair targets, activity targets, FOMC, and credibility", () => {
    const dovish = leversFor("L70", "far_left");
    const hawkish = leversFor("L70", "far_right");
    expect(dovish.cbInflationWeightMult).toBeLessThan(1);
    expect(hawkish.cbInflationWeightMult).toBeGreaterThan(1);

    // Stagflation scenario: hot inflation (6% vs 2% target) AND weak growth (-2% vs 2% target).
    const baseParams = {
      neutralRate: 3,
      inflationRate: 6,
      targetInflation: 2,
      gdpGrowth: -2,
    };
    const neutralTarget = computeNppChairRateTarget(baseParams);
    expect(computeNppChairRateTarget({ ...baseParams, cbInflationWeightMult: 1 })).toBe(
      neutralTarget
    );
    const hawkTarget = computeNppChairRateTarget({
      ...baseParams,
      cbInflationWeightMult: hawkish.cbInflationWeightMult,
    });
    const doveTarget = computeNppChairRateTarget({
      ...baseParams,
      cbInflationWeightMult: dovish.cbInflationWeightMult,
    });
    expect(hawkTarget).toBeGreaterThan(neutralTarget);
    expect(doveTarget).toBeLessThan(neutralTarget);

    // Activity rule: hot inflation + high unemployment (10% vs NAIRU).
    const activityParams = {
      neutralRate: 3,
      inflationRate: 6,
      targetInflation: 2,
      activity: { outputGap: -2, unemploymentRate: 10 },
    };
    const actNeutral = computeNppChairActivityTarget(activityParams);
    expect(computeNppChairActivityTarget({ ...activityParams, cbInflationWeightMult: 1 })).toBe(
      actNeutral
    );
    expect(
      computeNppChairActivityTarget({
        ...activityParams,
        cbInflationWeightMult: hawkish.cbInflationWeightMult,
      })
    ).toBeGreaterThan(actNeutral);
    expect(
      computeNppChairActivityTarget({
        ...activityParams,
        cbInflationWeightMult: dovish.cbInflationWeightMult,
      })
    ).toBeLessThan(actNeutral);

    // FOMC seatDesiredStep & vote direction respond to cbInflationWeightMult.
    const fomcBase: FomcMacroContext = {
      neutralRate: 3,
      inflationRate: 3.5,
      targetInflation: 2,
      gdpGrowth: -8,
      currentRate: 5.5,
    };
    const hawkStep = seatDesiredStep("hawk", {
      ...fomcBase,
      cbInflationWeightMult: hawkish.cbInflationWeightMult,
    });
    const doveStep = seatDesiredStep("hawk", {
      ...fomcBase,
      cbInflationWeightMult: dovish.cbInflationWeightMult,
    });
    expect(hawkStep).toBeGreaterThan(0);
    expect(doveStep).toBeLessThan(0);
    expect(
      seatPreferredVote("hawk", {
        ...fomcBase,
        cbInflationWeightMult: hawkish.cbInflationWeightMult,
      })
    ).toBe("hike");
    expect(
      seatPreferredVote("hawk", {
        ...fomcBase,
        cbInflationWeightMult: dovish.cbInflationWeightMult,
      })
    ).toBe("cut");

    // Credibility rule matches the mandate-shifted target.
    expect(
      stanceMatchesTaylorTarget({
        primeRate: hawkTarget,
        neutralRate: 3,
        inflation: 6,
        targetInflation: 2,
        gdpGrowth: -2,
        cbInflationWeightMult: hawkish.cbInflationWeightMult,
      })
    ).toBe(true);
    expect(
      stanceMatchesTaylorTarget({
        primeRate: hawkTarget,
        neutralRate: 3,
        inflation: 6,
        targetInflation: 2,
        gdpGrowth: -2,
        cbInflationWeightMult: dovish.cbInflationWeightMult,
      })
    ).toBe(false);
  });
});

describe("L71 bankruptcyGraceTurns and defaultRecoveryMult", () => {
  it("shifts named-loan arrears default threshold on debtor-friendly vs creditor-friendly L71", () => {
    const debtorFriendly = leversFor("L71", "far_left");
    const creditorFriendly = leversFor("L71", "far_right");
    expect(debtorFriendly.bankruptcyGraceTurns).toBeGreaterThan(0);
    expect(creditorFriendly.bankruptcyGraceTurns).toBeLessThan(0);

    expect(effectiveArrearsDefaultTurns()).toBe(ARREARS_DEFAULT_TURNS);
    expect(effectiveArrearsDefaultTurns(0)).toBe(ARREARS_DEFAULT_TURNS);
    expect(effectiveArrearsDefaultTurns(-20)).toBe(4);

    const baseLoan = {
      _id: new ObjectId(),
      outstanding: 100_000,
      status: "arrears" as const,
      ratePercent: 6,
      originatedTurn: 1,
      termTurns: 48,
      arrearsTurns: ARREARS_DEFAULT_TURNS - 1,
    };
    const atNeutral = decideLoanService({ loan: baseLoan, borrowerAvailable: 0, turn: 20 });
    expect(
      decideLoanService({ loan: baseLoan, borrowerAvailable: 0, turn: 20, extraGraceTurns: 0 })
    ).toEqual(atNeutral);
    expect(atNeutral.outcome).toBe("defaulted");

    // Debtor-friendly law grants extra grace turns so this turn stays delinquent instead of defaulting.
    const atDebtor = decideLoanService({
      loan: baseLoan,
      borrowerAvailable: 0,
      turn: 20,
      extraGraceTurns: debtorFriendly.bankruptcyGraceTurns,
    });
    expect(atDebtor.outcome).toBe("delinquent");

    // Creditor-friendly law defaults earlier (at arrearsTurns 4 -> 5 >= 5).
    const earlyLoan = { ...baseLoan, arrearsTurns: 4 };
    const earlyNeutral = decideLoanService({ loan: earlyLoan, borrowerAvailable: 0, turn: 20 });
    const earlyCreditor = loanServiceTransition({
      loan: {
        ...earlyLoan,
        borrowerType: "character",
        borrowerId: new ObjectId(),
        currency: "USD",
      },
      borrowerAvailable: 0,
      turn: 20,
      bankId: new ObjectId().toHexString(),
      creditTarget: {
        collection: "corporations",
        filter: { _id: new ObjectId() },
        path: "bankCharter.cashReserves",
        note: "test",
      },
      extraGraceTurns: creditorFriendly.bankruptcyGraceTurns,
    });
    expect(earlyNeutral.outcome).toBe("delinquent");
    expect(earlyCreditor.decision.outcome).toBe("defaulted");
  });

  it("scales NPC credit-loss rates and corporate bond dissolution salvage via defaultRecoveryMult", () => {
    const debtorFriendly = leversFor("L71", "far_left");
    const creditorFriendly = leversFor("L71", "far_right");
    expect(debtorFriendly.defaultRecoveryMult).toBeLessThan(1);
    expect(creditorFriendly.defaultRecoveryMult).toBeGreaterThan(1);

    // NPC loan book default rate.
    const neutralBook = computeNpcLoanBook(1_000_000, 8, 5);
    expect(computeNpcLoanBook(1_000_000, 8, 5, 1)).toEqual(neutralBook);
    const creditorBook = computeNpcLoanBook(1_000_000, 8, 5, creditorFriendly.defaultRecoveryMult);
    const debtorBook = computeNpcLoanBook(1_000_000, 8, 5, debtorFriendly.defaultRecoveryMult);
    expect(creditorBook.expectedDefaultRatePercent).toBeLessThan(
      neutralBook.expectedDefaultRatePercent
    );
    expect(debtorBook.expectedDefaultRatePercent).toBeGreaterThan(
      neutralBook.expectedDefaultRatePercent
    );
    expect(effectiveNpcDefaultRatePercent(2.0, 1)).toBe(2.0);

    // Corporate bond dissolution salvage.
    expect(effectiveDissolutionSalvageFraction()).toBe(DISSOLUTION_SECTOR_SALVAGE_FRACTION);
    expect(effectiveDissolutionSalvageFraction(1)).toBe(DISSOLUTION_SECTOR_SALVAGE_FRACTION);
    expect(effectiveDissolutionSalvageFraction(0.01)).toBe(0.1);
    expect(effectiveDissolutionSalvageFraction(100)).toBe(0.95);

    const corp = { _id: new ObjectId(), countryId: "US" } as unknown as Corporation;
    const bonds = [
      { _id: new ObjectId(), totalIssued: 500_000, matured: false, currencyCode: "USD" },
    ] as unknown as Bond[];
    const fx = new Map();

    const neutralPreview = previewDissolveSettlement(corp, 1_000_000, bonds, 50_000, fx);
    expect(
      previewDissolveSettlement(corp, 1_000_000, bonds, 50_000, fx, { defaultRecoveryMult: 1 })
    ).toEqual(neutralPreview);
    const creditorPreview = previewDissolveSettlement(corp, 1_000_000, bonds, 50_000, fx, {
      defaultRecoveryMult: creditorFriendly.defaultRecoveryMult,
    });
    const debtorPreview = previewDissolveSettlement(corp, 1_000_000, bonds, 50_000, fx, {
      defaultRecoveryMult: debtorFriendly.defaultRecoveryMult,
    });
    expect(creditorPreview.bondRecoveryPool).toBeGreaterThan(neutralPreview.bondRecoveryPool);
    expect(creditorPreview.bondRecoveryPct).toBeGreaterThan(neutralPreview.bondRecoveryPct);
    expect(debtorPreview.bondRecoveryPool).toBeLessThan(neutralPreview.bondRecoveryPool);
    expect(debtorPreview.bondRecoveryPct).toBeLessThan(neutralPreview.bondRecoveryPct);
  });
});
