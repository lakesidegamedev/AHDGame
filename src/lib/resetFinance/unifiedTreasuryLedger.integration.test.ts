import { computeRequiredIssuance } from "@/lib/sovereignDefault/requiredIssuance";
import { queryCountryBudget } from "@/lib/publicApi/nations";
import { executeTreasuryReserveTransfer } from "@/lib/budget/treasuryReserveTransfer";
import { debitTreasuryDepositInsurance } from "@/lib/banking/depositBookReturn";
import { collectBalances } from "@/lib/ledger/balanceSnapshot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { getDb } from "@/lib/mongodb";
import { resetLedgerShadowFlagCache } from "@/lib/ledger/featureFlag";
import { payOrganizationAid } from "@/lib/internationalOrganizations/aid";
import { chargeOrganizationDues } from "@/lib/internationalOrganizations/organizationFund";
import { processTreasuryTurn } from "@/lib/turn/treasuryTurn";
import { settleResetTreasuryCashTurn } from "./settleCashTurn";
import type { GameState } from "@/lib/db/types/gameState";
import type { BondTurnResult } from "@/lib/turn/bondTurn";
import {
  commitSovereignPrimary,
  loadPrimaryAccounting,
} from "@/lib/bonds/sovereignPrimarySettlement";
import {
  issueScheduledSovereignBondSeries,
  settleFundedSovereignBondMaturity,
} from "@/lib/bonds/sovereign";
import {
  loadSovereignMaturityWave,
  planSovereignMaturityWave,
  type SovereignMaturityPlan,
} from "@/lib/bonds/sovereignMaturityWave";
import { settleSovereignMaturityWaves } from "@/lib/bonds/sovereignMaturityBatch";
import { snapshotMoneySupply } from "@/lib/moneySupply/snapshot";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { KeyedQueue } from "@/lib/turn/settlementLanes";
import type { Bond } from "@/lib/db/types/bond";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const V2_SEEDS = Object.fromEntries(
  (["metrics", "cabinet"] as const).map((system) => [
    system,
    {
      worldId: "world-ca",
      revision: RESET_V2_SEED_REVISION[system],
      sourceTurn: 1,
      completedAt: "verified",
      verificationHash: "hash",
      countries: ["US", "UK", "JP", "CA"],
    },
  ])
);

function createCanadaUnifiedWorld(turn = 606) {
  const { memory } = createTransactionalMemoryDb();
  const db = memory as unknown as Db;
  vi.mocked(getDb).mockResolvedValue(db);

  memory.seed("gameConfig", [
    {
      _id: "default",
      ledgerShadow: false,
      treasuryCashLedgerEnabled: true,
      moneySupplyEnabled: true,
    },
  ]);
  memory.seed("gameState", [
    {
      _id: "current",
      currentTurn: turn - 1,
      preset: "2027-default",
      resetWorldId: "world-ca",
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetVersionSeeds: V2_SEEDS,
    },
  ]);
  memory.seed("exchangeRates", [
    { _id: "USD", currencyCode: "USD", rate: 1 },
    { _id: "CAD", currencyCode: "CAD", rate: 1.5 },
  ]);
  memory.seed("centralBanks", [
    {
      _id: "CA",
      countryId: "CA",
      currencyCode: "CAD",
      primeRate: 4,
      externalBroadMoney: 100_000,
      reserveBalance: 10_000,
    },
  ]);
  memory.seed("federalBudget", [
    {
      _id: "CA",
      countryId: "CA",
      currencyCode: "CAD",
      gdp: 3_000_000,
      revenue: { total: 48_000 },
      spending: { total: 48_000, debtInterest: 0 },
      debt: { principal: 100_000, interestRate: 0.048, ceiling: 200_000 },
      treasuryCashLocal: 0,
      treasuryBalance: 10_000,
    },
  ]);
  memory.seed("resetNationalTreasuries", [
    {
      _id: "CA",
      countryId: "CA",
      worldId: "world-ca",
      settledThroughTurn: turn - 1,
      cash: 50_000,
      debt: 100_000,
      debtCeiling: 200_000,
      emergencyAdvance: 0,
      arrears: { interest: 0, mandatory: 0, grants: 0, existing: 0, new: 0 },
      lastPaid: { interest: 0, mandatory: 0, grants: 0, existing: 0, new: 0 },
      lastEmergencyAdvanceDrawn: 0,
      lastAppropriationFinancing: 0,
    },
  ]);

  return { memory, db };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetLedgerShadowFlagCache();
});

describe("unified resetNationalTreasuries cash ledger (Ticket #1991)", () => {
  it("skips scheduled borrowing when Canadian cash covers the quarterly deficit", async () => {
    const { memory, db } = createCanadaUnifiedWorld(612);
    memory.seed("bondMarketPools", [{ _id: "CAD", cashLocal: 100_000, targetCashLocal: 0 }]);
    const budget = memory.collection("federalBudget").docs[0]!;
    budget.revenue = { total: 8_000 };
    expect(await computeRequiredIssuance(db, "CA", 612)).toBe(0);
    expect(await issueScheduledSovereignBondSeries(db, 612, new Date(0))).toBe(0);
    expect(memory.collection("bonds").docs).toHaveLength(0);
    expect(memory.collection("resetNationalTreasuries").docs[0]?.cash).toBe(50_000);
  });

  it("drains Cabinet v2 cash under primary deficit spending and allows scheduled sovereign issuance", async () => {
    const { memory, db } = createCanadaUnifiedWorld(612);
    memory.seed("bondMarketPools", [{ _id: "CAD", cashLocal: 500_000, targetCashLocal: 0 }]);
    const budget = memory.collection("federalBudget").docs[0]!;
    // Primary annual spending (960,000) exceeds both revenue (480,000) and seeded department
    // authority (48,000), creating a -10,000/turn primary deficit (-120,000/quarter).
    budget.fiscalYear = 2040;
    budget.revenue = { total: 480_000 };
    budget.spending = { total: 960_000, debtInterest: 0, byCategory: {}, stateGrants: 0 };
    budget.surplus = -480_000;
    budget.debt = { principal: 0, interestRate: 0.048, ceiling: 1_000_000 };
    const treasury = memory.collection("resetNationalTreasuries").docs[0]!;
    treasury.sourceTurn = 1;
    treasury.settledThroughTurn = 610;
    treasury.cash = 10_000;
    treasury.debt = 0;
    treasury.debtCeiling = 1_000_000;
    treasury.departmentAccountIds = ["CA:health"];
    memory.seed("resetDepartmentAccounts", [
      {
        _id: "CA:health",
        worldId: "world-ca",
        countryId: "CA",
        departmentId: "health",
        sourceTurn: 1,
        accruedThroughTurn: 610,
        lastAuthorityPaid: 0,
        annualAuthority: 48_000,
        grantReservation: 0,
        controllingSeatId: "health",
        openingAgencyNames: ["Health"],
        grossAnnualClaim: 48_000,
        familyGrossAnnualDemand: { L18: 48_000 },
        familyGrantReservation: {},
        balance: 0,
        encumbered: 0,
        arrears: 0,
        externallySettled: false,
        familyAnnualDemand: { L18: 48_000 },
        programAllocationPercents: {},
        lastProgramDelivery: {},
      },
    ]);
    memory.seed("resetDepartmentContinuity", [
      {
        _id: "CA",
        countryId: "CA",
        worldId: "world-ca",
        sourceTurn: 1,
        annualAuthority: 0,
        grantReservation: 0,
      },
    ]);

    const emptyBondFlows = {
      sovereignCashProceedsByCountry: {},
      sovereignDebtFaceIssuedByCountry: {},
      sovereignCouponPaidByCountry: {},
      sovereignMaturityCashPaidByCountry: {},
      sovereignDebtFaceRetiredByCountry: {},
    } as BondTurnResult;

    const caOnlySeeds = Object.fromEntries(
      (["metrics", "cabinet"] as const).map((system) => [
        system,
        { ...V2_SEEDS[system], countries: ["CA"] },
      ])
    );
    const gameState = {
      _id: "current",
      currentTurn: 610,
      preset: "2027-default",
      resetWorldId: "world-ca",
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetVersionSeeds: caOnlySeeds,
    } as unknown as GameState;

    // Turn 611 settles primary deficit (-10,000) and drains the 10,000 cash buffer to 0.
    await settleResetTreasuryCashTurn({
      db,
      gameState,
      turn: 611,
      bondFlows: emptyBondFlows,
      ready: { metrics: true, legislation: true, cabinet: true },
      treasuryCashLedgerEnabled: true,
    });
    expect(treasury.cash).toBe(0);
    expect((treasury.lastPaidByClaim as Record<string, number>)["CA:non_department_spending"]).toBe(
      19_000
    );

    // Turn 612 (quarterly issuance turn): with cash drained to 0, scheduled bonds actually issue.
    expect(await computeRequiredIssuance(db, "CA", 612)).toBe(120_000);
    const issued = await issueScheduledSovereignBondSeries(db, 612, new Date(0));
    expect(issued).toBeGreaterThan(0);
    expect((budget.debt as { principal: number }).principal).toBe(120_000);
    expect(treasury.cash).toBe(120_000);
  });

  it("uses fresh Cabinet cash for the whole quarter even when the budget holds a stale balance", async () => {
    const { memory, db } = createCanadaUnifiedWorld(612);
    const target = await loadPrimaryAccounting(db);
    const due = [
      { countryId: "CA", currencyCode: "CAD", _id: new ObjectId(), maturityTurn: 612 },
    ] as Bond[];
    const faceDue = new Map([["CA", 40_000]]);
    const before = await loadSovereignMaturityWave(
      db,
      due,
      undefined,
      target.resetTreasuryTargets,
      faceDue
    );
    expect(before.cashRedemptionCountries?.has("CA")).toBe(true);
    memory.collection("federalBudget").docs[0]!.treasuryCashLocal = 80_000;
    memory.collection("resetNationalTreasuries").docs[0]!.cash = 39_999;
    const after = await loadSovereignMaturityWave(
      db,
      due,
      undefined,
      target.resetTreasuryTargets,
      faceDue
    );
    expect(after.cashRedemptionCountries?.has("CA")).toBe(false);
  });

  it("credits organization aid only to the active treasury", async () => {
    const { memory, db } = createCanadaUnifiedWorld(606);
    memory.seed("organizationFunds", [
      {
        _id: new ObjectId(),
        organizationId: "UN",
        currencyCountryId: "US",
        balanceLocal: 2_000,
        duesRateAnnual: 0.00006,
      },
    ]);

    const ok = await payOrganizationAid(db, "UN", "CA", 1_000, {
      settlementKey: "aid-un-ca-606",
    });
    expect(ok).toBe(true);

    const caReset = await resetNationalTreasuriesCollection<{ _id: string; cash: number }>(
      db
    ).findOne({ _id: "CA", worldId: "world-ca" });
    const caBudget = memory.collection("federalBudget").docs.find((row) => row._id === "CA");
    // 1000 USD * 1.5 CAD/USD = 1500 CAD credited directly into resetNationalTreasuries.cash
    expect(caReset?.cash).toBe(51_500);
    expect(caBudget?.treasuryCashLocal).toBe(0);
    expect(caBudget?.treasuryBalance).toBe(10_000);

    // Replay is idempotent and does not double-credit.
    const replayOk = await payOrganizationAid(db, "UN", "CA", 1_000, {
      settlementKey: "aid-un-ca-606",
    });
    expect(replayOk).toBe(true);
    const caResetAfter = memory
      .collection("resetNationalTreasuries")
      .docs.find((row) => row._id === "CA");
    expect(caResetAfter?.cash).toBe(51_500);
  });

  it("debits organization dues only from the active treasury", async () => {
    const { memory, db } = createCanadaUnifiedWorld(606);
    memory.seed("organizationFunds", [
      {
        _id: new ObjectId(),
        organizationId: "UN",
        currencyCountryId: "CA",
        balanceLocal: 2_000,
        duesRateAnnual: 0.00006,
      },
    ]);
    const members = [{ countryId: "CA" as const, gdpUsd: 48_000_000 }];
    const collected = await chargeOrganizationDues(db, "UN", members);
    expect(collected).toBeGreaterThan(0);
    await chargeOrganizationDues(db, "UN", members);
    expect(memory.collection("resetNationalTreasuries").docs[0]?.cash).toBeCloseTo(
      50_000 - collected
    );
    expect(memory.collection("organizationFunds").docs[0]?.balanceLocal).toBeCloseTo(
      2_000 + collected
    );
    expect(memory.collection("federalBudget").docs[0]).toMatchObject({
      treasuryBalance: 10_000,
      treasuryCashLocal: 0,
    });
  });

  it("settles sovereign bond coupons from resetNationalTreasuries.cash even when federalBudget.treasuryCashLocal is 0", async () => {
    const { memory, db } = createCanadaUnifiedWorld(607);
    const bondId = new ObjectId("650000000000000000000191");
    memory.seed("bondMarketPools", [{ _id: "CAD", cashLocal: 0 }]);
    memory.seed("bonds", [
      {
        _id: bondId,
        issuerType: "sovereign",
        countryId: "CA",
        currencyCode: "CAD",
        couponRate: 4.8,
        maturityTurn: 620,
        matured: false,
        defaulted: false,
        publicFloat: 50,
        holders: [],
      },
    ]);

    await processTreasuryTurn(607);
    await processTreasuryTurn(607);

    const caReset = await resetNationalTreasuriesCollection<{ _id: string; cash: number }>(
      db
    ).findOne({ _id: "CA", worldId: "world-ca" });
    const caBudget = memory.collection("federalBudget").docs.find((row) => row._id === "CA");
    const pool = memory.collection("bondMarketPools").docs.find((row) => row._id === "CAD");

    // 50 units * 1000 face = 50,000 * 4.8% / 48 turns = 50 CAD coupon paid from resetNationalTreasuries.cash.
    expect(caReset?.cash).toBe(49_950);
    expect(caBudget?.treasuryCashLocal).toBe(0);
    expect(pool?.cashLocal).toBe(50);
  });

  it("credits sovereign primary proceeds and debits sovereign maturities (both single-bond and wave) onto resetNationalTreasuries.cash", async () => {
    const { memory, db } = createCanadaUnifiedWorld(608);
    memory.seed("bondMarketPools", [{ _id: "CAD", cashLocal: 20_000 }]);

    const accounting = await loadPrimaryAccounting(db);
    expect(accounting.resetTreasuryTargets?.get("CA")?.cashLocal).toBe(50_000);

    await commitSovereignPrimary(
      db,
      {
        key: "sovereign-primary:ca:608",
        countryId: "CA",
        turn: 608,
        currency: "CAD",
        budgetId: "CA",
        poolCash: 5_000,
        monetaryCash: 0,
        face: 5_000,
        annualCoupon: 250,
        now: new Date("2026-12-14T00:00:00Z"),
      },
      [],
      accounting
    );

    const afterPrimary = memory
      .collection("resetNationalTreasuries")
      .docs.find((row) => row._id === "CA");
    expect(afterPrimary?.cash).toBe(55_000);
    expect(memory.collection("federalBudget").docs[0]?.treasuryCashLocal).toBe(0);

    const holderId = new ObjectId();
    memory.seed("characters", [
      { _id: holderId, countryId: "CA", cashOnHand: 0, currencyBalances: { personal: { CAD: 0 } } },
    ]);
    const singleBond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "CA",
      currencyCode: "CAD",
      totalIssued: 2_000,
      couponRate: 5,
      maturityTurn: 608,
      matured: false,
      defaulted: false,
      holders: [{ characterId: holderId, units: 2 }],
      publicFloat: 0,
    } as unknown as Bond;
    const waveBond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "CA",
      currencyCode: "CAD",
      totalIssued: 3_000,
      couponRate: 5,
      maturityTurn: 608,
      matured: false,
      defaulted: false,
      holders: [{ characterId: holderId, units: 3 }],
      publicFloat: 0,
    } as unknown as Bond;
    memory.seed("bonds", [singleBond, waveBond] as unknown as Record<string, unknown>[]);

    // Per-bond funded maturity debits resetNationalTreasuries.cash.
    const singleResult = await settleFundedSovereignBondMaturity(db, {
      bond: singleBond,
      turn: 608,
      dueTurn: 608,
      currencyCode: "CAD",
      treasuryLocalPerAnchor: 1.5,
      nonBankRepaymentLocal: 2_000,
      holderLegs: [
        {
          collection: "characters",
          filter: { _id: holderId },
          path: "currencyBalances.personal.CAD",
          amount: 2_000,
          currencyCode: "CAD",
          localPerAnchor: 1.5,
          note: "Pay holder principal",
        },
      ],
      now: new Date("2026-12-14T00:00:00Z"),
    });
    expect(singleResult?.status).toBe("applied");

    const afterSingle = memory
      .collection("resetNationalTreasuries")
      .docs.find((row) => row._id === "CA");
    expect(afterSingle?.cash).toBe(53_000);
    expect(memory.collection("federalBudget").docs[0]?.treasuryCashLocal).toBe(0);

    // Wave maturity also loads and debits resetNationalTreasuries.cash.
    const { maturityPlans } = planSovereignMaturityWave([waveBond], (): SovereignMaturityPlan => ({
      treasuryValuation: {
        anchorRate: 1.5,
        anchorRateSource: "observed",
        anchorRatePreset: "modern",
      },
      currencyCode: "CAD",
      bankUnits: 0,
      nonBankRepaymentLocal: 3_000,
      holderLegs: [
        {
          collection: "characters",
          filter: { _id: holderId },
          path: "currencyBalances.personal.CAD",
          amount: 3_000,
          currencyCode: "CAD",
          localPerAnchor: 1.5,
          note: "Pay holder wave principal",
        },
      ],
      maturityEntries: [],
    }));
    const wave = await loadSovereignMaturityWave(db, [waveBond]);
    expect(wave.phaseStartTreasuryCash.get("CA")).toBe(53_000);
    const waveOutcome = await settleSovereignMaturityWaves(db, {
      turn: 608,
      now: new Date("2026-12-14T00:00:00Z"),
      dueSovereignBonds: [waveBond],
      maturityPlans,
      wave,
      lock: new KeyedQueue(),
      lanes: 1,
    });
    expect(waveOutcome.settled.has(waveBond._id.toHexString())).toBe(true);

    const afterWave = memory
      .collection("resetNationalTreasuries")
      .docs.find((row) => row._id === "CA");
    expect(afterWave?.cash).toBe(50_000);
    expect(memory.collection("federalBudget").docs[0]?.treasuryCashLocal).toBe(0);
    const holder = memory.collection("characters").docs[0];
    expect((holder?.currencyBalances as { personal?: { CAD?: number } })?.personal?.CAD).toBe(
      5_000
    );
  });

  it("reads resetNationalTreasuries.cash in moneySupply snapshot for governmentLiquid", async () => {
    const { memory, db } = createCanadaUnifiedWorld(609);
    const count = await snapshotMoneySupply(db, 609);
    expect(count).toBeGreaterThan(0);
    const cadSnap = memory
      .collection("moneySupplySnapshots")
      .docs.find((row) => row.currencyCode === "CAD");
    expect(cadSnap?.governmentLiquid).toBe(50_000);
  });
});

it("values the same spendable cash as the live treasury", async () => {
  const { db, memory } = createCanadaUnifiedWorld();
  const balances = await collectBalances(db, { treasuryCashLedgerEnabled: true });
  expect(balances["government_cash:CA:CAD"]).toBeCloseTo(
    Number(memory.collection("resetNationalTreasuries").docs[0]?.cash) / 1.5
  );
});

it("settles a reserve transfer once against the same treasury used for insurance", async () => {
  const { db, memory } = createCanadaUnifiedWorld();
  const command = {
    operationId: "transfer",
    countryId: "CA",
    amount: 100,
    turn: 606,
    isAdmin: true,
    actorId: new ObjectId(),
    actorName: "Test",
  } as const;
  await executeTreasuryReserveTransfer(db, command);
  await executeTreasuryReserveTransfer(db, command);
  await debitTreasuryDepositInsurance(db, "CAD", 300, true);
  expect(memory.collection("resetNationalTreasuries").docs[0]?.cash).toBe(49600);
  expect(memory.collection("centralBanks").docs[0]?.reserveBalance).toBe(10100);
  expect(memory.collection("federalBudget").docs[0]).toMatchObject({
    treasuryCashLocal: 0,
    treasuryBalance: 9600,
  });
  await expect(debitTreasuryDepositInsurance(db, "CAD", 50000, true)).rejects.toThrow();
  expect(memory.collection("federalBudget").docs[0]?.treasuryBalance).toBe(9600);
});

it("reports one spendable balance separately from the annual forecast and debt", async () => {
  const { db } = createCanadaUnifiedWorld();
  expect(await queryCountryBudget(db, "CA")).toMatchObject({
    treasuryCashLocal: 50000,
    treasuryBalance: 10000,
    balance: 0,
    debt: { principal: 100000 },
  });
});
