import {
  effectiveByCategory,
  nationalServiceFunding,
} from "@/lib/appropriations/rules/programFunding";
import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { processRegionalDebt } from "@/lib/budget/regionalDebtTurn";
import { collectFiscalTaxes } from "@/lib/budget/fiscalScaleTurn";
import { FISCAL_SCALE_STAGE } from "@/lib/budget/rules/fiscalScale";
import { getBankId } from "@/lib/centralBank/helpers";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { initializeEmployment } from "@/lib/labour/rules/employment";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import {
  HOUSEHOLD_SPENDING_POWER_KIND,
  PRODUCER_ACCOUNTS,
  producerMoveLedgerLegs,
} from "@/lib/market/producerMarket/liveFundingRules";
import { makeCorporation } from "@/lib/test-utils/factories";
import { runPensionBenefitsTurn } from "@/lib/pensions/pensionBenefits";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { runFundedProducerTurn } from "@/lib/turn/corporation/fundedProducerTurn";
import type { ProducerPhysicalEnv } from "@/lib/turn/corporation/producerPhysicalPreparation";
import { producerWalletId } from "@/lib/turn/corporation/producerWallets";
import type { CorporationLookups } from "@/lib/turn/corporation/types";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

interface WageTaxRunOptions {
  schoolVote?: number | null;
  spendingPowerShare?: number;
  pensionCash?: number;
  interrupt?: "federal" | "state";
  sameStateCodeAbroad?: boolean;
  rate?: number;
  incomeTaxPct: number;
  payrollTaxPct?: number;
  stateIncomeTaxPct?: number;
  politicalEconomyV2Enabled: boolean;
  householdSpendingPowerStage?: number;
}

async function runWageTaxTurn(options: WageTaxRunOptions) {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  const worldEpoch = "epoch-wage-tax-test";
  const turn = options.schoolVote === undefined ? 20 : 60;
  const corpId = new ObjectId();
  const sectorId = new ObjectId();
  const centralBankId = getBankId("US");
  const openingTreasuryCash = 500_000_000;
  const openingStateBalance = 10_000_000;
  const openingHouseholdCash = 150_000;

  const corp = makeCorporation({
    _id: corpId,
    name: "Heartland Foods",
    countryId: "US",
    liquidCurrencyCode: "USD",
    liquidCapital: 100_000_000,
    totalShares: 1_000_000,
    ceoType: "npp",
    producerPayables: { worldEpoch, turn: turn - 1, claims: [] },
  });
  const sector = {
    _id: sectorId,
    corporationId: corpId,
    sectorType: "agriculture" as const,
    strategyId: "standard",
    countryId: "US",
    stateId: "US_CA",
    capitalStock: (2_000_000 * TURNS_PER_DAY) / (1 - CAPITAL_DEPRECIATION_PER_TURN),
    capacityBookAnchor: 2_000_000,
    activeCapacityPercent: 100,
    mothballed: false,
    buildQueue: [],
    realizedRevenue: 2_000_000 * TURNS_PER_DAY,
    producerCapacity: { worldEpoch, turn: turn - 1 },
    producerInventory: {
      worldEpoch,
      turn: turn - 1,
      inputStock: COMMODITY_TYPES.map((commodity) => ({
        commodity,
        units: 100_000,
        value: 100_000,
      })),
      outputStock: [],
    },
    producerSettlement: {
      worldEpoch,
      turn: turn - 1,
      revenue: 2_000_000,
      inputsConsumed: 500_000,
      profit: 900_000,
    },
  };

  memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: worldEpoch,
      isActive: true,
      processingKind: "turn",
      isProcessing: true,
      processingTargetTurn: turn,
    },
  ]);
  memory.seed("gameConfig", [
    {
      _id: "default",
      politicalEconomyV2Enabled: options.politicalEconomyV2Enabled,
    },
  ]);
  if (options.pensionCash !== undefined) {
    const fund = createTransactionalMemoryDb().memory;
    fund.seed("gameState", [{ _id: "current", worldEpochId: worldEpoch }]);
    fund.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
    fund.seed("pensionSchemes", [
      {
        _id: new ObjectId(),
        unionId: new ObjectId(),
        countryId: "US",
        unionName: "Workers",
        assetsAnchor: options.pensionCash,
        liabilitiesAnchor: 500_000,
        benefitsInPaymentAnchor: 500_000,
      },
    ]);
    const payment = await runPensionBenefitsTurn(fund as unknown as Db, turn - 1);
    expect(payment.errors).toEqual([]);
    expect(payment.benefitsPaidAnchor).toBe(Math.min(10_000, options.pensionCash));
    expect(fund.collection("pensionSchemes").docs[0].assetsAnchor).toBe(
      options.pensionCash - payment.benefitsPaidAnchor
    );
    const receipts = fund.collection("bankMoneyMoves").docs;
    expect(receipts).toHaveLength(1);
    memory.seed("bankMoneyMoves", [
      ...receipts,
      { ...receipts[0], _id: "another-world", worldId: "old" },
      { ...receipts[0], _id: "another-turn", turn: turn - 2 },
    ]);
    // An audit entry alone cannot authorize cash.
    memory.seed("financialTxLog", [
      { type: "pension_benefit", turn: turn - 1, anchorAmount: -30000, meta: { countryId: "US" } },
    ]);
  }
  memory.seed("corporations", [{ ...corp }]);
  memory.seed("corporateSectors", [sector]);
  memory.seed("states", [
    {
      _id: "US_CA",
      countryId: "US",
      gdp: 4_000_000,
      population: 40_000_000,
      workingAgePopulation: 25_000_000,
    },
  ]);
  const schoolBudget =
    options.schoolVote === undefined
      ? undefined
      : {
          countryId: "US",
          spending: {
            total: 7200000000,
            debtInterest: 0,
            byCategory: { education: 4800000000, socialSecurity: 2400000000 },
            supplyPrograms: [
              { category: "education", programId: "schools", annual: 4800000000, protected: false },
              {
                category: "socialSecurity",
                programId: "retired",
                annual: 2400000000,
                protected: true,
              },
            ],
          },
          legislativeSupply: {
            revision: 1,
            grants:
              options.schoolVote === null
                ? []
                : [
                    {
                      periodStart: 49,
                      kind: "annual" as const,
                      billId: "act",
                      effectiveTurn: 49,
                      through: 96,
                      lines: [{ programId: "schools", percent: options.schoolVote }],
                    },
                  ],
          },
        };
  memory.seed("federalBudget", [
    {
      _id: "US_FEDERAL",
      countryId: "US",
      currencyCode: "USD",
      gdp: 4_000_000_000_000,
      treasuryCashLocal: openingTreasuryCash,
      taxRates: {
        incomeTax: options.incomeTaxPct,
        incomeTaxMiddle: options.incomeTaxPct,
        payrollTax: options.payrollTaxPct ?? 0,
        salesTax: 0,
        tariffs: 0,
      },
      revenue: {
        total: 1_200_000_000_000,
        domesticCorporateTax: 200_000_000_000,
        foreignCorporateTax: 0,
      },
      fiscalScale: {
        turn: turn - 1,
        scale: 0.0005,
        rawScale: 0.0005,
        capped: false,
        source: "observed",
        fundedOutputLocal: 40_000_000,
        smoothedFundedOutputLocal: 40_000_000,
        bookGdpPerTurnLocal: 4_000_000_000_000 / 48,
        history: [],
      },
      spending: {
        total: 630_000_000_000,
        debtInterest: 0,
        byCategory: {
          healthcare: 300_000_000_000,
          defense: 150_000_000_000,
          socialSecurity: 100_000_000_000,
          infrastructure: 80_000_000_000,
        },
      },
      ...schoolBudget,
    },
  ]);
  memory.seed("stateBudgets", [
    {
      _id: "US_CA_BUDGET",
      stateId: "US_CA",
      countryId: "US",
      balance: openingStateBalance,
      taxRates: {
        incomeTax: options.stateIncomeTaxPct ?? 0,
        salesTax: 0,
      },
      spending: { byCategory: {}, total: 0 },
      revenue: { incomeTax: 480_000_000, total: 480_000_000 },
    },
    ...(options.sameStateCodeAbroad
      ? [
          {
            _id: "foreign-budget",
            stateId: "US_CA",
            countryId: "CA",
            taxRates: { incomeTax: 22 },
            balance: 100,
            spending: { byCategory: {}, total: 0 },
          },
        ]
      : []),
  ]);
  memory.seed("statePolicies", []);
  memory.seed("macroCountries", []);
  memory.seed("centralBanks", [
    {
      _id: centralBankId,
      countryId: "US",
      externalBroadMoney: 50_000_000_000,
    },
  ]);
  const walletId = producerWalletId(worldEpoch, {
    kind: "households",
    countryId: "US",
    stateId: "US_CA",
    currency: "USD",
  });
  memory.seed(PRODUCER_ACCOUNTS, [
    {
      _id: walletId,
      worldEpoch,
      kind: "households",
      countryId: "US",
      stateId: "US_CA",
      currency: "USD",
      cash: openingHouseholdCash,
    },
  ]);
  memory.seed("producerMarketOutcomes", [
    {
      _id: `${worldEpoch}:${turn - 1}`,
      worldEpoch,
      turn: turn - 1,
      books: [
        {
          countryId: "US",
          commodity: "food",
          supply: 1000,
          demand: 950,
          filled: 950,
          imports: 0,
          exports: 0,
        },
      ],
    },
  ]);

  const lookups = {
    preset: "2027-default",
    eraYear: 2033,
    eraUnitScale: 1,
    gdpAnchorRate: 1,
    politicalEconomyV2Enabled: options.politicalEconomyV2Enabled,
    corporations: [corp],
    sectorsByCorp: new Map([[corpId.toString(), [sector]]]),
    corpById: new Map([[corpId.toString(), corp]]),
    federalBudgets: memory.collection("federalBudget").docs.map((b) =>
      schoolBudget
        ? {
            ...b,
            spending: {
              ...schoolBudget.spending,
              byCategory: effectiveByCategory(schoolBudget, turn, 1),
            },
          }
        : b
    ),
    exchangeRatesByCurrency: new Map([["USD", options.rate ?? 1]]),
    priceRatioByCommodity: new Map(COMMODITY_TYPES.map((c) => [c, 1] as const)),
    statePriceRatioByState: new Map(),
    stateMetricsByState: new Map([
      [
        "US_CA",
        {
          economic: { medianIncome: { value: 80_000 } },
          labourEmployment: initializeEmployment(1_000, 10, 100, turn - 1),
        },
      ],
    ]),
    politicalBoardByState: new Map(),
    stateTransportSpendingByState: new Map(),
    statePopulationByState: new Map([["US_CA", 40_000_000]]),
    stateIncomeSharesByState: new Map(),
    stateGdpByState: new Map([["US_CA", 4_000_000]]),
    countryGdpByCountry: new Map([["US", 4_000_000]]),
    stateCountryMap: new Map([["US_CA", "US"]]),
    primeRateByCountry: new Map([["US", 4.5]]),
    labourTightnessByState: new Map([["US_CA", 0.1]]),
    workforceSkillByState: new Map([["US_CA", 50]]),
    rawWorkforceSkillByState: new Map([["US_CA", 50]]),
    activeDisasterEffectsByState: new Map(),
    stateResourceCapacityByState: new Map(),
    extractionCapacityUtilBySector: new Map(),
    marketShareBySectorId: new Map(),
    stateSectorSpecializationByState: new Map(),
    domesticCorpTaxRateByCountry: new Map(),
    foreignCorpTaxRateByCountry: new Map(),
    domesticStateCorpTaxRateByState: new Map(),
    foreignStateCorpTaxRateByState: new Map(),
    personalTopIncomeTaxRateByState: new Map(),
    activeSubsidies: [],
    subsidiesByKey: new Map(),
    tariffsByKey: new Map(),
    activeFtaPairs: new Set(),
    embargoesByPair: new Map(),
  } as unknown as CorporationLookups;

  const env = {
    lookups,
    currentTurn: turn,
    currentYear: 2033,
    techTreesEnabled: false,
    labour: {
      wagesEnabled: false,
      unionsEnabled: false,
      fullEnabled: false,
      noStrikeProtectedSectorIds: new Set<string>(),
      wageFloorBySectorId: new Map<string, number>(),
    },
    wageIndexByState: new Map(),
    automationIndexByState: new Map(),
    labourDemandByState: new Map(),
    labourDemandWageIndexByState: new Map(),
    pendingStrikeEvents: [],
    fiscalScaleStage: schoolBudget ? FISCAL_SCALE_STAGE.TAX_AND_SPEND : FISCAL_SCALE_STAGE.MEASURE,
    fundedBookStage: 1,
    householdSpendingPowerStage: options.householdSpendingPowerStage ?? 0,
    householdSpendingPowerStartTurn: 1,
    householdSpendingPowerShare: options.spendingPowerShare,
    demandScaleRampStage: 0,
  } as unknown as ProducerPhysicalEnv;

  const run = () =>
    runFundedProducerTurn(db, {
      turn,
      worldEpoch,
      firstFundedTurn: 1,
      seedHouseholds: false,
      lookups,
      env,
    });

  if (options.interrupt) {
    const journal = memory.collection("bankMoneyMoves");
    const insert = journal.insertOne.bind(journal);
    const kind =
      options.interrupt === "state"
        ? "producer_state_wage_withholding"
        : "producer_wage_withholding_treasury";
    const fault = vi.spyOn(journal, "insertOne").mockImplementation(async (doc, ...rest) => {
      if (doc.kind === kind) throw new Error("interrupted wage transfer");
      return insert(doc, ...rest);
    });
    try {
      await expect(run()).rejects.toThrow("interrupted wage transfer");
      if (options.interrupt === "federal") {
        expect(
          memory.collection("federalBudget").docs[0].wageWithholdingReceiptsLocal
        ).toBeUndefined();
      }
    } finally {
      fault.mockRestore();
      if (options.rate) lookups.exchangeRatesByCurrency.set("USD", 2.5);
    }
  }
  const result = await run();
  const receipt = result.receiptsBySectorId.get(sectorId.toHexString())!;
  const sectorDoc = memory
    .collection("corporateSectors")
    .docs.find((d) => String(d._id) === sectorId.toHexString())!;
  const walletDoc = memory.collection(PRODUCER_ACCOUNTS).docs.find((d) => d._id === walletId)!;
  const fedDoc = memory.collection("federalBudget").docs.find((d) => d._id === "US_FEDERAL")!;
  const stateDoc = memory.collection("stateBudgets").docs.find((d) => d._id === "US_CA_BUDGET")!;
  const moves = memory.collection("bankMoneyMoves").docs;
  const settlementLabourPaid = (sectorDoc.producerSettlement as { labourPaid?: number } | undefined)
    ?.labourPaid;

  return {
    db,
    memory,
    worldEpoch,
    turn,
    wagesPaid: settlementLabourPaid ?? receipt.labour ?? 0,
    householdCash: walletDoc.cash as number,
    producerCash: memory.collection("corporations").docs[0].liquidCapital as number,
    treasuryCash: fedDoc.treasuryCashLocal as number,
    funding: schoolBudget ? nationalServiceFunding(schoolBudget, turn, 1) : undefined,
    treasuryCashDelta: (fedDoc.treasuryCashLocal as number) - openingTreasuryCash,
    stateCashDelta: (stateDoc.balance as number) - openingStateBalance,
    wageWithholdingReceiptsLocal: fedDoc.wageWithholdingReceiptsLocal as
      { amountLocal: number; turn: number } | undefined,
    moves,
  };
}

describe("Political Economy V2 real funded wage withholding accounting", () => {
  it("reconciles a school vote with purchases, refunds and both treasuries while protected payments continue", async () => {
    const options = {
      politicalEconomyV2Enabled: true,
      incomeTaxPct: 20,
      payrollTaxPct: 10,
      stateIncomeTaxPct: 5,
    };
    const shutdown = await runWageTaxTurn({ ...options, schoolVote: null });
    const amount = (row: typeof shutdown, kind: string) =>
      row.moves
        .filter((move) => move.kind === kind)
        .reduce((sum, move) => sum + (move.legs as { amount: number }[])[0].amount, 0);
    expect(shutdown.funding?.status).toBe("shutdown");
    expect(amount(shutdown, "producer_public_treasury_funding")).toBe(0);
    expect(amount(shutdown, "producer_household_transfer")).toBe(900);
    for (const schoolVote of [50, 100, 150]) {
      const row = await runWageTaxTurn({ ...options, schoolVote });
      const fraction = schoolVote / 100;
      expect(row.funding?.lines).toContainEqual({
        category: "education",
        planned: 4800000000,
        available: 4800000000 * fraction,
      });
      expect(row.funding?.lines).toContainEqual({
        category: "socialSecurity",
        planned: 2400000000,
        available: 2400000000,
      });
      const advanced = amount(row, "producer_public_treasury_funding");
      const refunded = amount(row, "producer_public_treasury_return");
      // Only the food producer can fill the school order in this market.
      expect(advanced).toBeCloseTo(1800 * fraction, 6);
      expect(refunded).toBeCloseTo(1584 * fraction, 6);
      expect(row.producerCash - shutdown.producerCash).toBeCloseTo(advanced - refunded, 5);
      expect(shutdown.treasuryCashDelta - row.treasuryCashDelta).toBeCloseTo(
        advanced - refunded,
        5
      );
      expect(row.wageWithholdingReceiptsLocal).toEqual(shutdown.wageWithholdingReceiptsLocal);
      expect(amount(row, "producer_household_transfer")).toBe(900);
      expect(row.householdCash).toBeCloseTo(shutdown.householdCash, 6);
      expect(row.stateCashDelta).toBeCloseTo(shutdown.stateCashDelta, 6);
    }
  });
  it.each([7_000, 10_000])(
    "credits only the prior turn pension paid from %i cash, even on retry",
    async (pensionCash) => {
      const options = { incomeTaxPct: 40, politicalEconomyV2Enabled: true };
      const baseline = await runWageTaxTurn(options);
      const paid = await runWageTaxTurn({ ...options, pensionCash, interrupt: "federal" });
      expect(paid.wagesPaid).toBeCloseTo(baseline.wagesPaid, 6);
      expect(paid.treasuryCashDelta).toBeCloseTo(baseline.treasuryCashDelta, 6);
      const purchases = paid.producerCash - baseline.producerCash;
      expect(purchases).toBeGreaterThan(0);
      expect(paid.householdCash - baseline.householdCash + purchases).toBeCloseTo(pensionCash, 6);
      expect(paid.moves.find((m) => m.kind === "producer_household_transfer")?.legs).toContainEqual(
        expect.objectContaining({
          kind: "mint",
          note: expect.stringContaining(`${pensionCash} anchor paid by private pensions`),
        })
      );
      const transfers = (run: typeof paid) =>
        run.moves
          .filter((m) => m.kind === "producer_household_transfer")
          .reduce((sum, m) => sum + (m.legs as { amount: number }[])[0].amount, 0);
      expect(transfers(paid) - transfers(baseline)).toBeCloseTo(pensionCash, 6);
    }
  );

  it("keeps the pension payment separate from spending support", async () => {
    const options = {
      incomeTaxPct: 0,
      politicalEconomyV2Enabled: true,
      householdSpendingPowerStage: 1,
      spendingPowerShare: 0.001,
    };
    const baseline = await runWageTaxTurn(options);
    const paid = await runWageTaxTurn({ ...options, pensionCash: 10_000 });
    const support = (run: typeof paid) =>
      run.moves
        .filter((m) => m.kind === HOUSEHOLD_SPENDING_POWER_KIND)
        .reduce((sum, m) => sum + (m.legs as { amount: number }[])[0].amount, 0);
    expect(support(baseline)).toBeGreaterThan(0);
    const change =
      paid.householdCash - baseline.householdCash + (paid.producerCash - baseline.producerCash);
    expect(change - (support(paid) - support(baseline))).toBeCloseTo(10_000, 5);
  });

  it("leaves household cash unchanged with the new rules off or no benefits paid", async () => {
    for (const enabled of [false, true]) {
      const options = { incomeTaxPct: 40, politicalEconomyV2Enabled: enabled };
      const baseline = await runWageTaxTurn(options);
      const run = await runWageTaxTurn({ ...options, pensionCash: enabled ? 0 : 10_000 });
      expect(run.householdCash).toBe(baseline.householdCash);
      expect(run.producerCash).toBe(baseline.producerCash);
    }
  });

  it("moves actual withheld income tax from household wallet cash to Treasury cash (0% vs 60% without spending support)", async () => {
    const zeroTax = await runWageTaxTurn({
      incomeTaxPct: 0,
      politicalEconomyV2Enabled: true,
      householdSpendingPowerStage: 0,
    });
    const highTax = await runWageTaxTurn({
      incomeTaxPct: 60,
      politicalEconomyV2Enabled: true,
      householdSpendingPowerStage: 0,
    });

    // Employer pays the same gross wage bill.
    expect(zeroTax.wagesPaid).toBeGreaterThan(0);
    expect(highTax.wagesPaid).toBeCloseTo(zeroTax.wagesPaid, 6);

    // At 0% income tax, zero wage withholding moves to Treasury.
    expect(zeroTax.treasuryCashDelta).toBeCloseTo(0, 6);
    expect(zeroTax.wageWithholdingReceiptsLocal).toBeUndefined();

    // At 60% income tax (effective withholding = 0.55 * 60% = 33%), exact withholding moves
    // out of the household wallet and into federalBudget.treasuryCashLocal.
    const expectedWithheld = highTax.wagesPaid * 0.33;
    expect(highTax.treasuryCashDelta).toBeCloseTo(expectedWithheld, 4);
    expect(highTax.householdCash).toBeLessThan(zeroTax.householdCash);
    expect(zeroTax.householdCash - highTax.householdCash).toBeCloseTo(expectedWithheld, 4);
    expect(highTax.wageWithholdingReceiptsLocal).toEqual({
      amountLocal: expect.closeTo(expectedWithheld, 4),
      turn: highTax.turn,
    });

    // Every applied withholding MoneyMove produces balanced zero-sum ledger legs.
    const withholdingMoves = highTax.moves.filter(
      (m) => m.kind === "producer_wage_withholding_treasury"
    );
    expect(withholdingMoves).toHaveLength(1);
    const legs = producerMoveLedgerLegs(withholdingMoves[0] as never);
    expect(legs).not.toBeNull();
    expect(legs!.reduce((sum, l) => sum + l.anchorAmount, 0)).toBeCloseTo(0, 9);
  });

  it("routes federal income+payroll withholding to federal Treasury and state income tax to stateBudgets.balance", async () => {
    const run = await runWageTaxTurn({
      incomeTaxPct: 40,
      payrollTaxPct: 10,
      stateIncomeTaxPct: 10,
      politicalEconomyV2Enabled: true,
      householdSpendingPowerStage: 0,
    });
    const expectedFederal = run.wagesPaid * (0.4 * 0.55 + 0.1 * 0.5);
    const expectedState = run.wagesPaid * (0.1 * 0.55);
    expect(run.treasuryCashDelta).toBeCloseTo(expectedFederal, 4);
    expect(run.stateCashDelta).toBeCloseTo(expectedState, 4);
  });

  it.each(["federal", "state"] as const)(
    "replays an interrupted %s payment once and records only delivered tax",
    async (interrupt) => {
      const options = {
        incomeTaxPct: 40,
        payrollTaxPct: 10,
        stateIncomeTaxPct: 10,
        politicalEconomyV2Enabled: true,
      };
      const expected = await runWageTaxTurn(options);
      const retry = await runWageTaxTurn({ ...options, interrupt });
      expect(retry.treasuryCashDelta).toBeCloseTo(expected.treasuryCashDelta, 5);
      expect(retry.stateCashDelta).toBeCloseTo(expected.stateCashDelta, 5);
      expect(retry.householdCash).toBeCloseTo(expected.householdCash, 5);
      expect(retry.wageWithholdingReceiptsLocal).toEqual(expected.wageWithholdingReceiptsLocal);
      expect(retry.moves.filter((m) => String(m.kind).includes("wage_withholding"))).toHaveLength(
        2
      );
    }
  );

  it("does not post sub-precision wages as treasury payments", async () => {
    const run = await runWageTaxTurn({
      rate: 1.5,
      incomeTaxPct: 40,
      payrollTaxPct: 10,
      stateIncomeTaxPct: 10,
      politicalEconomyV2Enabled: true,
    });
    expect(run.wagesPaid).toBeLessThan(1e-7);
    expect(run.treasuryCashDelta).toBe(0);
    expect(run.stateCashDelta).toBe(0);
    expect(run.moves.some((m) => String(m.kind).includes("wage_withholding"))).toBe(false);
  });

  it("uses the frozen currency rate on a state retry with the federal payment complete", async () => {
    const rate = 1.1;
    const run = await runWageTaxTurn({
      rate,
      incomeTaxPct: 40,
      payrollTaxPct: 10,
      stateIncomeTaxPct: 10,
      politicalEconomyV2Enabled: true,
      interrupt: "state",
    });
    expect(run.wagesPaid).toBeGreaterThan(0);
    expect(run.treasuryCashDelta).toBeCloseTo(run.wagesPaid * 0.27 * rate, 4);
    expect(run.stateCashDelta).toBeCloseTo(run.wagesPaid * 0.055 * rate, 4);
    expect(run.wageWithholdingReceiptsLocal?.amountLocal).toBeCloseTo(run.treasuryCashDelta, 5);
    expect(run.moves.filter((m) => m.kind === "producer_tariff_treasury")).toHaveLength(0);
  });

  it("uses the household country when two budgets use the same state code", async () => {
    const run = await runWageTaxTurn({
      incomeTaxPct: 0,
      stateIncomeTaxPct: 10,
      politicalEconomyV2Enabled: true,
      sameStateCodeAbroad: true,
    });
    expect(run.stateCashDelta).toBeCloseTo(run.wagesPaid * 0.055, 4);
    expect(run.memory.collection("stateBudgets").docs[1].balance).toBe(100);
  });

  it("counts a paid state income tax only once when settling the regional budget", async () => {
    const run = await runWageTaxTurn({
      incomeTaxPct: 40,
      stateIncomeTaxPct: 10,
      politicalEconomyV2Enabled: true,
    });
    expect(run.stateCashDelta).toBeGreaterThan(0);
    await processRegionalDebt(run.db, run.turn);
    const state = run.memory.collection("stateBudgets").docs[0];
    expect(state.balance).toBeCloseTo(20_000_000, 2);
    await processRegionalDebt(run.db, run.turn);
    expect(state.balance).toBeCloseTo(20_000_000, 2);
    await processRegionalDebt(run.db, run.turn + 1);
    expect(state.balance).toBeCloseTo(30_000_000, 2);
  });

  it("nets already-withheld wage taxes inside collectFiscalTaxes under fiscalScaleStage >= 2 (zero double taxation)", async () => {
    const run = await runWageTaxTurn({
      incomeTaxPct: 60,
      politicalEconomyV2Enabled: true,
      householdSpendingPowerStage: 0,
    });
    const withheldLocal = run.treasuryCashDelta;
    expect(withheldLocal).toBeGreaterThan(0);

    // Book non-corporate revenue per turn = $1T / 48 = $20.833B; scale = 0.0005 => gross due = $10,416,666.67.
    // Set scale small enough that gross due is just above withheldLocal so we see exact netting.
    const tinyScale = (withheldLocal + 5_000) / (1_000_000_000_000 / 48);
    const budget = run.memory.collection("federalBudget").docs.find((d) => d._id === "US_FEDERAL")!;
    const collected = await collectFiscalTaxes(run.db, {
      turn: run.turn,
      worldEpoch: run.worldEpoch,
      budgets: [budget as never],
      scaleByBudget: new Map([["US_FEDERAL", tinyScale]]),
      rateByCurrency: new Map([["USD", 1]]),
    });
    // Only the $5,000 residual above already-withheld wage taxes is collected (not gross withheldLocal + $5,000).
    expect(collected.get("US_FEDERAL")).toBeCloseTo(5_000, 2);
  });

  it("keeps strict flag-off parity when politicalEconomyV2Enabled is false", async () => {
    const zeroV1 = await runWageTaxTurn({
      incomeTaxPct: 0,
      politicalEconomyV2Enabled: false,
      householdSpendingPowerStage: 0,
    });
    const highV1 = await runWageTaxTurn({
      incomeTaxPct: 60,
      politicalEconomyV2Enabled: false,
      householdSpendingPowerStage: 0,
    });
    expect(highV1.treasuryCashDelta).toBe(0);
    expect(highV1.householdCash).toBeCloseTo(zeroV1.householdCash, 6);
  });
});
