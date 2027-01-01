import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import type { BondTurnResult } from "@/lib/turn/bondTurn";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import {
  openingNationalTreasurySnapshots,
  type ResetNationalTreasurySnapshot,
} from "./rules/treasurySnapshot";
import { buildResetAuthorityClaims } from "./rules/authorityClaims";
import { settleLiveDepartmentTurn } from "./rules/liveDepartmentTurn";
import { ANNUAL_APPROPRIATION_REDUCTION_LINE } from "@/lib/budget/rules/annualAppropriations";
import { settleResetTreasuryCashTurn } from "./settleCashTurn";
import type { ResetDepartmentAccountSnapshot } from "./rules/liveDepartmentAccount";

const countries = ["US", "UK", "JP"] as const;
type CashWrite<T> = {
  updateOne: {
    filter: {
      _id: string;
      worldId: string;
      settledThroughTurn?: number;
      accruedThroughTurn?: number;
    };
    update: { $set: Partial<T>; $unset?: Record<string, unknown> };
  };
};
const ready = { metrics: true, legislation: true, cabinet: true };
const state = {
  currentTurn: 1,
  resetWorldId: "world",
  metricsSystemVersion: "v2",
  cabinetSystemVersion: "v2",
  resetVersionSeeds: Object.fromEntries(
    Object.entries(RESET_V2_SEED_REVISION).map(([system, revision]) => [
      system,
      {
        worldId: "world",
        revision,
        sourceTurn: 1,
        completedAt: "done",
        verificationHash: "verified",
      },
    ])
  ),
} as GameState;
const flow = {
  sovereignCashProceedsByCountry: {},
  sovereignDebtFaceIssuedByCountry: {},
  sovereignCouponPaidByCountry: {},
  sovereignMaturityCashPaidByCountry: {},
  sovereignDebtFaceRetiredByCountry: {},
} as BondTurnResult;

const strayUsProgram = {
  country: "US",
  scope: "national",
  familyId: "L18",
  choice: "leave_to_states",
  fundingAccountId: null,
};

function expectOnlyUsHeld(
  treasuries: ResetNationalTreasurySnapshot[],
  accounts: ResetDepartmentAccountSnapshot[]
) {
  expect(treasuries[0]!.settledThroughTurn).toBe(1);
  expect(accounts[0]!.accruedThroughTurn).toBe(1);
  expect(accounts[0]!.lastAuthorityPaid).toBe(0);
  expect(treasuries.slice(1).every((treasury) => treasury.settledThroughTurn === 2)).toBe(true);
  expect(
    accounts
      .slice(1)
      .every((account) => account.accruedThroughTurn === 2 && account.lastAuthorityPaid === 10)
  ).toBe(true);
}

function fixture() {
  const mock = createMockDb();
  const treasuries = openingNationalTreasurySnapshots("world", 1, {
    US: { debt: 100, debtCeiling: 200 },
    UK: { debt: 100, debtCeiling: 200 },
    JP: { debt: 100, debtCeiling: 200 },
  });
  const accounts = countries.map((countryId) => ({
    _id: `${countryId}:health`,
    worldId: "world",
    countryId,
    departmentId: "health",
    sourceTurn: 1,
    accruedThroughTurn: 1,
    lastAuthorityPaid: 0,
    annualAuthority: 480,
    grantReservation: 0,
    controllingSeatId: "health",
    openingAgencyNames: ["Health"],
    grossAnnualClaim: 480,
    familyGrossAnnualDemand: { L18: 480 },
    familyGrantReservation: {},
    balance: 0,
    encumbered: 0,
    arrears: 0,
    externallySettled: false,
    familyAnnualDemand: { L18: 480 },
    programAllocationPercents: {},
    lastProgramDelivery: {},
  })) as ResetDepartmentAccountSnapshot[];
  for (const treasury of treasuries)
    treasury.departmentAccountIds = [`${treasury.countryId}:health`];
  const continuity = countries.map((countryId) => ({
    _id: countryId,
    countryId,
    worldId: "world",
    sourceTurn: 1,
    annualAuthority: 0,
    grantReservation: 0,
  }));
  const budgets = countries.map((countryId) => ({
    countryId,
    fiscalYear: 2028,
    revenue: { total: 480 },
    debt: { principal: 100, ceiling: 200 },
  }));
  for (const [name, rows] of [
    ["resetNationalTreasuries", treasuries],
    ["resetDepartmentAccounts", accounts],
    ["resetDepartmentContinuity", continuity],
    ["federalBudget", budgets],
    ["resetLawPrograms", []],
  ] as const) {
    mock
      .collection(name)
      .find.mockReturnValue({ toArray: vi.fn(async () => structuredClone(rows)) });
  }
  const enacted = vi.fn().mockResolvedValue([]);
  mock.collection("annualBudgets").find.mockReturnValue({ sort: () => ({ toArray: enacted }) });
  // Emulate the compare-and-swap and persistent readback, not just write success.
  mock
    .collection("resetNationalTreasuries")
    .bulkWrite.mockImplementation(async (ops: CashWrite<ResetNationalTreasurySnapshot>[]) => {
      let matchedCount = 0;
      for (const op of ops) {
        const { filter, update } = op.updateOne;
        const row = treasuries.find(
          (candidate) =>
            candidate._id === filter._id &&
            candidate.worldId === filter.worldId &&
            candidate.settledThroughTurn === filter.settledThroughTurn
        );
        if (row) {
          Object.assign(row, update.$set);
          for (const key of Object.keys(update.$unset ?? {})) {
            Reflect.deleteProperty(row, key);
          }
          matchedCount++;
        }
      }
      return { matchedCount };
    });
  mock
    .collection("resetDepartmentAccounts")
    .bulkWrite.mockImplementation(async (ops: CashWrite<ResetDepartmentAccountSnapshot>[]) => {
      let matchedCount = 0;
      for (const op of ops) {
        const { filter, update } = op.updateOne;
        const row = accounts.find(
          (candidate) =>
            candidate._id === filter._id &&
            candidate.worldId === filter.worldId &&
            candidate.accruedThroughTurn === filter.accruedThroughTurn
        );
        if (row) {
          Object.assign(row, update.$set);
          for (const key of Object.keys(update.$unset ?? {})) {
            Reflect.deleteProperty(row, key);
          }
          matchedCount++;
        }
      }
      return { matchedCount };
    });
  const run = (overrides = {}) =>
    settleResetTreasuryCashTurn({
      db: mock as unknown as Db,
      gameState: state,
      turn: 2,
      bondFlows: flow,
      ready,
      ...overrides,
    });
  return { mock, accounts, treasuries, budgets, enacted, run };
}

describe("v2 treasury and paid Cabinet turn integration", () => {
  beforeEach(() => vi.clearAllMocks());
  it("freezes the cash statement on replay and separates direct transfers between settlements", async () => {
    const { treasuries, budgets, run } = fixture();
    const book = treasuries[0]!;
    book.cash = 50;
    budgets[0]!.revenue.total = 960;
    await run();
    expect(book.lastSettlement).toEqual({
      turn: 2,
      opening: 50,
      revenue: 20,
      authorityPaid: 10,
      bondNet: 0,
      financing: 0,
      closing: 60,
    });
    book.cash += 3;
    budgets[0]!.revenue.total = 480;
    await run();
    expect(book.lastSettlement?.closing).toBe(60);
    expect(book.cash).toBe(63);
    await run({ gameState: { ...state, currentTurn: 2 }, turn: 3 });
    expect(book.lastSettlement).toMatchObject({
      turn: 3,
      previousClosing: 60,
      opening: 63,
      revenue: 10,
      authorityPaid: 10,
      closing: 63,
    });
  });
  it("never lets an omnibus percentage override an enacted annual ceiling across claims, payments, or cash turns", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { accounts, budgets, enacted, run } = fixture();
      const us = accounts[0]!;
      us.familyAnnualDemand = { L18: 100 };
      us.annualAuthority = 100;
      const reserve = {
        _id: "US",
        worldId: "world",
        countryId: "US" as const,
        sourceTurn: 1,
        grossAnnualClaim: 0,
        annualAuthority: 0,
        grantReservation: 0,
      };
      // Direct rule check: a 60-unit annual cap with a 200% omnibus supply MUST schedule
      // 60 units across the 48-turn year, never 120.
      const appropriatedDemand = new Map<string, Record<string, number>>([
        ["US:health", { L18: 60 }],
      ]);
      const supply200 = new Map<string, Record<string, number>>([["US:health", { L18: 200 }]]);
      let annualScheduledByClaims = 0;
      let annualScheduledByDept = 0;
      for (let turn = 2; turn <= 49; turn++) {
        const claims = buildResetAuthorityClaims(
          [us],
          reserve,
          turn,
          appropriatedDemand,
          supply200
        );
        annualScheduledByClaims += claims[0]!.amount;
        const dept = settleLiveDepartmentTurn({
          account: { ...us, accruedThroughTurn: turn - 1 },
          turn,
          authorityPaid: claims[0]!.amount,
          appropriatedDemand: { L18: 60 },
          supplyByFamily: { L18: 200 },
        });
        annualScheduledByDept += dept.scheduledAuthority;
      }
      expect(annualScheduledByClaims).toBe(60);
      expect(annualScheduledByDept).toBe(60);

      // End-to-end cash turn check: US uses the enacted annual budget ceiling (240/yr = 5/turn),
      // ignoring a 200% legislativeSupply grant on the same budget document.
      us.familyAnnualDemand = { L18: 480, L16: 480 };
      us.annualAuthority = 960;
      Object.assign(budgets[0]!, {
        legislativeSupply: {
          revision: 1,
          grants: [
            {
              periodStart: 1,
              effectiveTurn: 1,
              through: 192,
              kind: "omnibus",
              durationYears: 4,
              billId: "omni-200",
              lines: [{ programId: "L18", percent: 200 }],
            },
          ],
        },
      });
      enacted.mockResolvedValue([
        {
          countryId: "US",
          fiscalYear: 2027,
          limits: [{ departmentId: "health", discretionaryLimit: 240 }],
        },
      ]);
      await run({ enforceAnnualAppropriations: true });
      // Discretionary L18 capped at 240/48 = 5; mandatory L16 preserved at 480/48 = 10; total = 15.
      expect(us.lastAuthorityPaid).toBe(15);
      expect(us.lastProgramDelivery.L18?.outlaid).toBe(5);
      expect(us.lastProgramDelivery.L16?.outlaid).toBe(10);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("never cuts spending during preview rollover even when an omnibus grant lapses", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { treasuries, accounts, run } = fixture();
      for (const treasury of treasuries) treasury.settledThroughTurn = 39;
      for (const account of accounts) account.accruedThroughTurn = 39;
      // Turn 40 is past the US fiscal boundary with no active legislativeSupply grant.
      // With annual enforcement off (preview mode), existing funding continues untouched.
      await run({
        gameState: { ...state, currentTurn: 39 },
        turn: 40,
        enforceAnnualAppropriations: false,
      });
      expect(accounts[0]!.lastAuthorityPaid).toBe(10);
      expect(accounts[0]!.lastProgramDelivery.L18?.outlaid).toBe(10);
      expect(accounts[1]!.lastAuthorityPaid).toBe(10);
      expect(accounts[2]!.lastAuthorityPaid).toBe(10);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("carries forward the last enacted US annual package on rollover when a replacement is late", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { treasuries, accounts, budgets, enacted, run } = fixture();
      for (const treasury of treasuries) treasury.settledThroughTurn = 39;
      for (const account of accounts) account.accruedThroughTurn = 39;
      budgets[0]!.fiscalYear = 2028;
      accounts[0]!.familyAnnualDemand.L16 = 480;
      accounts[0]!.annualAuthority += 480;
      // Only FY 2027 was enacted (FY 2028 is late/defeated): FY 2027 carries forward.
      enacted.mockResolvedValue([
        {
          countryId: "US",
          fiscalYear: 2027,
          limits: [{ departmentId: "health", discretionaryLimit: 240 }],
        },
      ]);
      await run({
        gameState: { ...state, currentTurn: 39 },
        turn: 40,
        enforceAnnualAppropriations: true,
      });
      expect(accounts[0]!.lastProgramDelivery.L18?.outlaid).toBe(5);
      expect(accounts[0]!.lastProgramDelivery.L16?.outlaid).toBe(10);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("halts non-annual-budget v2 discretionary deliveries on lapse when enforced and restores future supply", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { treasuries, accounts, budgets, run } = fixture();
      for (const treasury of treasuries) treasury.settledThroughTurn = 59;
      for (const account of accounts) account.accruedThroughTurn = 59;
      const uk = accounts[1]!;
      uk.familyAnnualDemand.L16 = 480;
      uk.annualAuthority += 480;
      uk.balance = 100;
      // UK fiscal year starts at turn 13 in-year, so turn 61 is period 2 (lapsed without grant).
      const at = (turn: number) =>
        run({
          gameState: { ...state, currentTurn: turn - 1 },
          turn,
          enforceAnnualAppropriations: true,
        });
      await at(60);
      expect(uk.lastProgramDelivery.L18).toEqual({
        requested: 0,
        outlaid: 0,
        implementationFactor: 0,
      });
      expect(uk.lastProgramDelivery.L16?.outlaid).toBe(10);
      expect(uk.unpaidAuthority).toBe(0);
      expect(uk.balance).toBe(100);
      const frozen = structuredClone(uk);
      await at(60);
      expect(uk).toEqual(frozen);
      Object.assign(budgets[1]!, {
        legislativeSupply: {
          revision: 1,
          grants: [
            {
              periodStart: 13,
              effectiveTurn: 61,
              through: 108,
              kind: "omnibus",
              durationYears: 2,
              billId: "approved",
              lines: [{ programId: "L18", percent: 50 }],
            },
          ],
        },
      });
      uk.programAllocationPercents.L18 = 200;
      await at(61);
      expect(uk.lastProgramDelivery.L18).toEqual({
        requested: 5,
        outlaid: 5,
        implementationFactor: 0.5,
        metricEffectMultiplier: expect.closeTo(7 / 12, 8),
      });
      expect(uk.lastProgramDelivery.L16?.outlaid).toBe(10);
      expect(uk.unpaidAuthority).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("uses the frozen sovereign supply receipt after an interrupted department write", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { mock, treasuries, accounts, budgets, run } = fixture();
      for (const treasury of treasuries) treasury.settledThroughTurn = 59;
      for (const account of accounts) account.accruedThroughTurn = 59;
      accounts[1]!.balance = 100;
      const at = () =>
        run({
          gameState: { ...state, currentTurn: 59 },
          turn: 60,
          enforceAnnualAppropriations: true,
        });
      mock
        .collection("resetDepartmentAccounts")
        .bulkWrite.mockRejectedValueOnce(new Error("interrupted"));
      await expect(at()).rejects.toThrow("interrupted");
      const closedCash = structuredClone(treasuries[1]);
      Object.assign(budgets[1]!, {
        legislativeSupply: {
          revision: 1,
          grants: [
            {
              periodStart: 13,
              effectiveTurn: 60,
              through: 108,
              kind: "omnibus",
              durationYears: 2,
              billId: "later",
              lines: [],
            },
          ],
        },
      });
      await at();
      expect(accounts[1]!.lastProgramDelivery.L18?.outlaid).toBe(0);
      expect(accounts[1]!.balance).toBe(100);
      expect(treasuries[1]).toEqual(closedCash);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not duplicate a funded bond service liability or create spendable cash", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { treasuries, accounts, run } = fixture();
    await run({
      bondFlows: {
        ...flow,
        sovereignServiceAlreadyFunded: true,
        sovereignCouponPaidByCountry: { US: 13 },
      },
    });
    expect(treasuries[0]!.emergencyAdvance).toBe(0);
    expect(treasuries[0]!.cash).toBe(0);
    expect(accounts[0]!.lastAuthorityPaid).toBe(10);
    const settled = structuredClone(treasuries);
    await run({
      bondFlows: {
        ...flow,
        sovereignServiceAlreadyFunded: true,
        sovereignCouponPaidByCountry: { US: 13 },
      },
    });
    expect(treasuries).toEqual(settled);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[treasury-cash] funded bond reconciliation gap",
      expect.objectContaining({
        countryId: "US",
        worldId: "world",
        turn: 2,
        amountLocal: 3,
        couponCashPaid: 13,
        openingCash: 0,
      })
    );
    warn.mockRestore();
  });
  it("keeps principal aligned through cash refunding and in-kind rollover", async () => {
    const { treasuries, budgets, run } = fixture();
    // Thirty redeemed and replaced in cash, plus a net twenty of new debt.
    // An in-kind exchange of the remaining stock changes neither cash nor debt.
    budgets[0]!.debt.principal = 120;
    const bondFlows = {
      ...flow,
      sovereignDebtFaceIssuedByCountry: { US: 50 },
      sovereignCashProceedsByCountry: { US: 45 },
      sovereignDebtFaceRetiredByCountry: { US: 100 },
      sovereignMaturityCashPaidByCountry: { US: 30 },
    };
    await run({ bondFlows });
    expect(treasuries[0]!.debt).toBe(120);
    expect(treasuries[0]!.cash).toBe(15);
    const settled = structuredClone(treasuries);
    await run({ bondFlows });
    expect(treasuries).toEqual(settled);
    expect(treasuries[1]!.debt).toBe(100);
  });
  it("retires funded maturity face independently of its cash payment and only once", async () => {
    const { treasuries, budgets, run } = fixture();
    budgets[0]!.debt.principal = 70;
    const bondFlows = {
      ...flow,
      sovereignDebtFaceRetiredByCountry: { US: 30 },
      sovereignMaturityCashPaidByCountry: { US: 20 },
    };
    await run({ bondFlows });
    expect(treasuries[0]!.debt).toBe(70);
    await run({ bondFlows });
    expect(treasuries[0]!.debt).toBe(70);
    expect(treasuries[1]!.debt).toBe(100);
  });
  it("does no reads or writes for v1", async () => {
    const { mock, run } = fixture();
    expect(await run({ ready: { metrics: false, legislation: false, cabinet: false } })).toEqual({
      countries: 0,
      accounts: 0,
      advanced: 0,
      replayed: 0,
    });
    expect(mock.collectionMocks.resetNationalTreasuries!.find).not.toHaveBeenCalled();
  });
  it("pays actual authority once and replays without a second cash credit", async () => {
    const { accounts, treasuries, mock, run } = fixture();
    expect(await run()).toEqual({ countries: 3, accounts: 3, advanced: 3, replayed: 0 });
    expect(
      accounts.every((account) => account.lastAuthorityPaid === 10 && account.balance === 0)
    ).toBe(true);
    expect(treasuries.every((treasury) => treasury.cash === 0)).toBe(true);
    expect(
      await run({ bondFlows: { ...flow, sovereignCashProceedsByCountry: { US: 900 } } })
    ).toEqual({ countries: 3, accounts: 3, advanced: 0, replayed: 3 });
    expect(mock.collectionMocks.resetNationalTreasuries!.bulkWrite).toHaveBeenCalledTimes(1);
    expect(mock.collectionMocks.resetDepartmentAccounts!.bulkWrite).toHaveBeenCalledTimes(1);
  });
  it("values a treasury cash ledger witness from the currency rate, not the country id", async () => {
    const { mock, run, treasuries, budgets } = fixture();
    treasuries[0]!.cash = 10;
    budgets[0]!.revenue.total = 960;
    Object.assign(budgets[0]!, { spending: { total: 1_680, debtInterest: 240 } });
    mock.collection("gameConfig").findOne.mockResolvedValue({ ledgerShadow: true });
    mock.collection("exchangeRates").find.mockReturnValue({
      toArray: vi.fn(async () => [
        { _id: "US", countryId: "US", currencyCode: "USD", rate: 1 },
        { _id: "UK", countryId: "UK", currencyCode: "GBP", rate: 0.75 },
        { _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 130 },
      ]),
    });
    await expect(run()).resolves.toMatchObject({ advanced: 3 });
    expect(mock.collection("ledgerEntries").insertMany).toHaveBeenCalledTimes(1);
  });
  it("recovers a cash receipt committed before departmental persistence failed", async () => {
    const { mock, run, accounts } = fixture();
    mock.collectionMocks.resetDepartmentAccounts!.bulkWrite.mockRejectedValueOnce(
      new Error("connection lost")
    );
    await expect(run()).rejects.toThrow("connection lost");
    expect(await run()).toMatchObject({ advanced: 3 });
    expect(accounts.every((account) => account.lastAuthorityPaid === 10)).toBe(true);
    expect(mock.collectionMocks.resetNationalTreasuries!.bulkWrite).toHaveBeenCalledTimes(1);
  });
  it("observes a continued appropriation without cutting a payment", async () => {
    const { enacted, accounts, run } = fixture();
    enacted.mockResolvedValue([
      {
        countryId: "US",
        fiscalYear: 2027,
        limits: [{ departmentId: "health", discretionaryLimit: 0 }],
      },
    ]);
    await run({ enforceAnnualAppropriations: false });
    expect(accounts[0]!.lastAuthorityPaid).toBe(10);
  });

  it("enforces an explicit zero and replays the original ceiling after a partial write", async () => {
    const { enacted, treasuries, accounts, mock, run } = fixture();
    enacted.mockResolvedValueOnce([
      {
        countryId: "US",
        fiscalYear: 2027,
        limits: [{ departmentId: "health", discretionaryLimit: 0 }],
      },
    ]);
    accounts[0]!.balance = 100;
    mock.collectionMocks.resetDepartmentAccounts!.bulkWrite.mockRejectedValueOnce(
      new Error("connection lost")
    );

    await expect(run({ enforceAnnualAppropriations: true })).rejects.toThrow("connection lost");
    expect(treasuries[0]!.lastPaidByClaim?.["US:health"]).toBe(0);
    await run({ enforceAnnualAppropriations: false });
    expect(accounts[0]).toMatchObject({
      balance: 100,
      unpaidAuthority: 0,
      lastAuthorityPaid: 0,
      lastProgramDelivery: { L18: { requested: 0, outlaid: 0, implementationFactor: 0 } },
    });
    expect(accounts[1]!.lastAuthorityPaid).toBe(10);
    expect(mock.collectionMocks.resetNationalTreasuries!.bulkWrite).toHaveBeenCalledOnce();
  });
  it("preflights malformed bond flows before any cash or account mutation", async () => {
    const { mock, run } = fixture();
    await expect(run({ bondFlows: {} })).rejects.toThrow("capture");
    expect(mock.collectionMocks.resetNationalTreasuries!.bulkWrite).not.toHaveBeenCalled();
    expect(mock.collectionMocks.resetDepartmentAccounts!.bulkWrite).not.toHaveBeenCalled();
  });
  it("holds a wrong-world account's country and settles the others", async () => {
    const { accounts, treasuries, run } = fixture();
    accounts[0]!.worldId = "old-world";
    await expect(run()).rejects.toThrow(/held US \(2 of 3 settled\): US: .*identity/);
    expectOnlyUsHeld(treasuries, accounts);
  });
  it("cannot silently drop a seeded account even when it has no arrears", async () => {
    const { accounts, treasuries, run } = fixture();
    treasuries[0]!.departmentAccountIds!.push("US:education");
    await expect(run()).rejects.toThrow(/held US .*Missing seeded/);
    expectOnlyUsHeld(treasuries, accounts);
  });
  it("names the lagging country and turns when a cash receipt skips a turn", async () => {
    const { accounts, treasuries, run } = fixture();
    treasuries[0]!.settledThroughTurn = treasuries[0]!.settledThroughTurn - 1;
    await expect(run()).rejects.toThrow(
      /skipped a turn: US settled through \d+, settling \d+ \(opened at \d+\)/
    );
    expect(treasuries[0]!.settledThroughTurn).toBe(0);
    expect(accounts[0]!.accruedThroughTurn).toBe(1);
    expect(treasuries.slice(1).every((treasury) => treasury.settledThroughTurn === 2)).toBe(true);
  });
  it("rejects unpaid department authority that does not match the sovereign receipt", async () => {
    const { accounts, treasuries, run } = fixture();
    accounts[0]!.unpaidAuthority = 1;
    await expect(run()).rejects.toThrow(/held US .*reconcile/);
    expectOnlyUsHeld(treasuries, accounts);
  });
  // Turn 126 in production: a law left a stray education line in one country
  // and the single throw froze cash for every v2 country for 28 turns.
  it("holds only the country with a stray inactive Cabinet line", async () => {
    const { mock, accounts, treasuries, run } = fixture();
    mock.collection("resetLawPrograms").find.mockReturnValue({
      toArray: vi.fn(async () => [strayUsProgram]),
    });
    await expect(run()).rejects.toThrow(
      "V2 cash settlement held US (2 of 3 settled): US: Inactive Cabinet family retains authority L18"
    );
    expectOnlyUsHeld(treasuries, accounts);
  });
  it("settles a repaired country on retry without paying the others twice", async () => {
    const { mock, accounts, treasuries, run } = fixture();
    const programs = mock.collection("resetLawPrograms");
    programs.find.mockReturnValue({ toArray: vi.fn(async () => [strayUsProgram]) });
    await expect(run()).rejects.toThrow("held US");
    const settled = structuredClone(treasuries.slice(1));
    programs.find.mockReturnValue({ toArray: vi.fn(async () => []) });
    expect(await run()).toEqual({ countries: 3, accounts: 3, advanced: 1, replayed: 2 });
    expect(treasuries.slice(1)).toEqual(settled);
    expect(treasuries[0]!.settledThroughTurn).toBe(2);
    expect(accounts.every((account) => account.lastAuthorityPaid === 10)).toBe(true);
    const writes = mock.collectionMocks.resetNationalTreasuries!.bulkWrite.mock.calls;
    expect(writes).toHaveLength(2);
    expect(writes[1]![0]).toHaveLength(1);
  });
  it("keeps settling healthy countries on later turns while one stays held", async () => {
    const { mock, accounts, treasuries, run } = fixture();
    mock.collection("resetLawPrograms").find.mockReturnValue({
      toArray: vi.fn(async () => [strayUsProgram]),
    });
    await expect(run()).rejects.toThrow("held US");
    mock.collection("resetLawPrograms").find.mockReturnValue({ toArray: vi.fn(async () => []) });
    await expect(run({ gameState: { ...state, currentTurn: 2 }, turn: 3 })).rejects.toThrow(
      /held US \(2 of 3 settled\): US: V2 cash receipt skipped a turn: US settled through 1, settling 3/
    );
    expect(treasuries.map((treasury) => treasury.settledThroughTurn)).toEqual([1, 3, 3]);
    expect(accounts.map((account) => account.accruedThroughTurn)).toEqual([1, 3, 3]);
  });
  it("writes nothing when every country is behind, as in a world already frozen", async () => {
    const { mock, treasuries, run } = fixture();
    for (const treasury of treasuries) treasury.settledThroughTurn -= 1;
    await expect(run()).rejects.toThrow("held US, UK, JP (0 of 3 settled)");
    expect(mock.collectionMocks.resetNationalTreasuries!.bulkWrite).not.toHaveBeenCalled();
    expect(mock.collectionMocks.resetDepartmentAccounts!.bulkWrite).not.toHaveBeenCalled();
  });
  it("records a bond emergency while still paying enacted authority", async () => {
    const { accounts, treasuries, run } = fixture();
    await run({ bondFlows: { ...flow, sovereignCouponPaidByCountry: { US: 13 } } });
    expect(treasuries[0]!.emergencyAdvance).toBe(3);
    expect(treasuries[0]!.fiscalCrisis?.reason).toBe("emergency_advance");
    expect(treasuries[0]!.lastAppropriationFinancing).toBe(10);
    expect(accounts[0]!.lastAuthorityPaid).toBe(10);
    expect(accounts[0]!.unpaidAuthority).toBe(0);
    expect(accounts[1]!.lastAuthorityPaid).toBe(10);
  });
  it("does not double-count bond cash flows when bondTurn settled on resetNationalTreasuries", async () => {
    const { treasuries, budgets, run } = fixture();
    // Bond proceeds (+50) and coupon (-10) already landed directly on opening.cash before resetTreasuryCash.
    treasuries[0]!.cash = 40;
    budgets[0]!.debt.principal = 150;
    await run({
      treasuryCashLedgerEnabled: true,
      bondFlows: {
        ...flow,
        sovereignCashProceedsByCountry: { US: 50 },
        sovereignDebtFaceIssuedByCountry: { US: 50 },
        sovereignCouponPaidByCountry: { US: 10 },
        sovereignServiceAlreadyFunded: true,
        sovereignResetTreasuryCashSettledByCountry: { US: 1 },
      },
    });
    // Revenue is 480/48 = +10 and department authority is 10, so closing cash stays 40
    // (NOT 40 + 50 - 10 = 80 from double-counting bond proceeds and coupon).
    expect(treasuries[0]!.cash).toBe(40);
    expect(treasuries[0]!.debt).toBe(150);
    expect(treasuries[0]!.emergencyAdvance).toBe(0);
  });
  it("clears fiscalCrisis from resetNationalTreasuries once debt and advances return below ceiling", async () => {
    const { mock, treasuries, budgets, run } = fixture();
    treasuries[0]!.cash = 100;
    treasuries[0]!.debt = 120;
    treasuries[0]!.fiscalCrisis = { sinceTurn: 1, reason: "debt_ceiling" };
    budgets[0]!.debt.principal = 120;
    budgets[0]!.debt.ceiling = 200;
    await run({ bondFlows: flow });
    expect(treasuries[0]!.fiscalCrisis).toBeUndefined();
    const writes = mock.collectionMocks.resetNationalTreasuries!.bulkWrite.mock.calls;
    const usWrite = (
      writes[0]![0] as Array<{
        updateOne: { filter: { _id: string }; update: { $unset?: Record<string, unknown> } };
      }>
    ).find((op) => op.updateOne.filter._id === "US");
    expect(usWrite?.updateOne.update.$unset).toEqual({ fiscalCrisis: "" });
  });

  it("debits non-department primary spending so deficit countries draw down cash instead of hoarding revenue", async () => {
    const { treasuries, accounts, budgets, run } = fixture();
    const book = treasuries[0]!;
    book.cash = 10;
    // Revenue = 960/yr (20/turn), total spending = 1_680/yr (35/turn) with 240/yr (5/turn)
    // debt interest -> primary spending = 1_440/yr (30/turn), of which Cabinet baseline is 10/turn
    // and non-department primary spending is 20/turn. Net primary deficit = -10/turn.
    budgets[0]!.revenue.total = 960;
    Object.assign(budgets[0]!, {
      spending: { total: 1_680, debtInterest: 240 },
    });

    await run();
    expect(accounts[0]!.lastAuthorityPaid).toBe(10);
    expect(book.lastPaidByClaim?.["US:non_department_spending"]).toBe(20);
    expect(book.lastSettlement).toEqual({
      turn: 2,
      opening: 10,
      revenue: 20,
      authorityPaid: 30,
      bondNet: 0,
      financing: 0,
      closing: 0,
    });
    expect(book.cash).toBe(0);

    // Next turn with opening cash 0: deficit records appropriation financing rather than hoarding cash.
    await run({ gameState: { ...state, currentTurn: 2 }, turn: 3 });
    expect(book.cash).toBe(0);
    expect(book.lastAppropriationFinancing).toBe(10);
    expect(book.lastSettlement).toEqual({
      turn: 3,
      previousClosing: 0,
      opening: 0,
      revenue: 20,
      authorityPaid: 30,
      bondNet: 0,
      financing: 10,
      closing: 0,
    });
  });

  it("preserves annual appropriation cuts without double-subtracting or re-absorbing them", async () => {
    const { treasuries, accounts, budgets, enacted, run } = fixture();
    const book = treasuries[0]!;
    book.cash = 100;
    budgets[0]!.revenue.total = 960;
    // Unreduced primary spending = 1_440/yr (30/turn): 480/yr Cabinet + 960/yr non-department.
    // Annual discretionary cap cuts Cabinet from 480/yr to 240/yr (-240/yr = -5/turn),
    // leaving budget.spending.total = 1_200/yr (25/turn).
    Object.assign(budgets[0]!, {
      spending: {
        total: 1_200,
        debtInterest: 0,
        byCategory: { [ANNUAL_APPROPRIATION_REDUCTION_LINE]: -240 },
      },
    });
    enacted.mockResolvedValue([
      {
        countryId: "US",
        fiscalYear: 2027,
        limits: [{ departmentId: "health", discretionaryLimit: 240 }],
      },
    ]);

    await run({ enforceAnnualAppropriations: true });
    expect(accounts[0]!.lastAuthorityPaid).toBe(5);
    expect(book.lastPaidByClaim?.["US:non_department_spending"]).toBe(20);
    expect(book.lastSettlement?.authorityPaid).toBe(25);
    expect(book.cash).toBe(95);
  });

  it("keeps non-department spending from re-absorbing a lapsed supply cut in non-annual v2 countries", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { treasuries, accounts, budgets, run } = fixture();
      for (const treasury of treasuries) treasury.settledThroughTurn = 59;
      for (const account of accounts) account.accruedThroughTurn = 59;
      treasuries[1]!.cash = 100;
      budgets[1]!.revenue.total = 960;
      // UK unreduced primary spending = 1_440/yr (30/turn) = 10/turn Cabinet + 20/turn non-department.
      // Under supply lapse, UK:health drops from 10 to 0; non-department stays 20, total paid = 20.
      Object.assign(budgets[1]!, {
        spending: { total: 1_440, debtInterest: 0 },
      });

      await run({
        gameState: { ...state, currentTurn: 59 },
        turn: 60,
        enforceAnnualAppropriations: true,
      });
      expect(accounts[1]!.lastAuthorityPaid).toBe(0);
      expect(treasuries[1]!.lastPaidByClaim?.["UK:non_department_spending"]).toBe(20);
      expect(treasuries[1]!.lastSettlement?.authorityPaid).toBe(20);
      expect(treasuries[1]!.cash).toBe(100);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  describe("shadow ledger and missed turns", () => {
    // Production keys rate rows by country and quotes them by currency.
    function ledgerFixture() {
      const base = fixture();
      base.treasuries[0]!.cash = 50;
      base.budgets[0]!.revenue.total = 960;
      base.mock.collection("gameConfig").findOne.mockResolvedValue({ ledgerShadow: true });
      base.mock.collection("exchangeRates").find.mockReturnValue({
        toArray: vi.fn(async () => [
          { _id: "US", currencyCode: "USD", rate: 1 },
          { _id: "UK", currencyCode: "GBP", rate: 0.7 },
          { _id: "JP", currencyCode: "JPY", rate: 140 },
        ]),
      });
      return base;
    }

    it("values ledger entries from rate rows keyed by country", async () => {
      const { mock, accounts, run } = ledgerFixture();
      await run();
      expect(mock.collection("ledgerEntries").insertMany).toHaveBeenCalledTimes(1);
      expect(accounts[0]!.accruedThroughTurn).toBe(2);
    });

    it("still funds departments when the ledger cannot be written", async () => {
      const { mock, accounts, treasuries, run } = ledgerFixture();
      mock.collection("exchangeRates").find.mockReturnValue({
        toArray: vi.fn(async () => {
          throw new Error("rates unavailable");
        }),
      });
      await run();
      expect(treasuries[0]!.cash).toBe(60);
      expect(accounts.every((account) => account.accruedThroughTurn === 2)).toBe(true);
    });

    it("pays the departments a failed turn left unpaid, then settles the next", async () => {
      const { mock, accounts, treasuries, run } = fixture();
      mock.collection("resetDepartmentAccounts").bulkWrite.mockRejectedValueOnce(new Error("boom"));
      await expect(run()).rejects.toThrow("boom");
      await run({ gameState: { ...state, currentTurn: 2 }, turn: 3 });
      expect(treasuries.every((row) => row.settledThroughTurn === 3)).toBe(true);
      expect(accounts.every((row) => row.accruedThroughTurn === 3)).toBe(true);
    });

    it("recovers a treasury that was then held for a further turn", async () => {
      const { mock, accounts, treasuries, run } = fixture();
      mock.collection("resetDepartmentAccounts").bulkWrite.mockRejectedValueOnce(new Error("boom"));
      await expect(run()).rejects.toThrow("boom");
      await run({ gameState: { ...state, currentTurn: 3 }, turn: 4 });
      expect(treasuries.every((row) => row.settledThroughTurn === 4)).toBe(true);
      expect(accounts.every((row) => row.accruedThroughTurn === 4)).toBe(true);
    });

    // Turn 1071 in production: Canada raised two departments while their pay was overdue.
    it.each([
      ["raised", 960, 20],
      ["lowered", 240, 5],
    ])(
      "delivers an old receipt after the department budget was %s",
      async (_change, annual, perTurn) => {
        const { mock, accounts, treasuries, run } = fixture();
        const deliver = mock.collection("resetDepartmentAccounts").bulkWrite;
        deliver.mockRejectedValueOnce(new Error("boom"));
        await expect(run()).rejects.toThrow("boom");
        accounts[0]!.annualAuthority = annual;
        accounts[0]!.familyAnnualDemand = { L18: annual };
        deliver.mockClear();

        await run({ gameState: { ...state, currentTurn: 3 }, turn: 4 });

        const paid = deliver.mock.calls.flatMap((call: unknown[]) =>
          (call[0] as CashWrite<ResetDepartmentAccountSnapshot>[])
            .filter((op) => op.updateOne.filter._id === "US:health")
            .map((op) => op.updateOne.update.$set!.lastAuthorityPaid)
        );
        expect(paid).toEqual([10, perTurn, perTurn]);
        expect(accounts[0]).toMatchObject({ accruedThroughTurn: 4, unpaidAuthority: 0 });
        expect(treasuries[0]!.settledThroughTurn).toBe(4);
      }
    );

    it("recovers a 16-turn gap without double-paying the receipted turn or replaying bond flows", async () => {
      const { mock, accounts, treasuries, budgets, run } = fixture();
      // 10/turn revenue matches 10/turn authority so each recovered turn leaves cash unchanged.
      budgets[0]!.revenue.total = 480;
      budgets[0]!.debt.principal = 1000;
      treasuries[0]!.cash = 100;
      treasuries[0]!.debt = 1200;
      mock.collection("resetDepartmentAccounts").bulkWrite.mockRejectedValueOnce(new Error("boom"));
      await expect(run()).rejects.toThrow("boom");
      // Turn 2 settled treasury cash without delivering departments (accruedThroughTurn stays 1).
      expect(treasuries[0]!.settledThroughTurn).toBe(2);
      expect(treasuries[0]!.cash).toBe(100);
      expect(accounts[0]!.accruedThroughTurn).toBe(1);
      // Simulate direct inter-turn debit so cash diverges from lastSettlement.closing.
      treasuries[0]!.cash = 90;
      const treasuryBulk = mock.collection("resetNationalTreasuries").bulkWrite;
      treasuryBulk.mockClear();
      // Next run at turn 19 means turn 19 - 1 - 2 = 16 missed turns (> old cap of 12).
      // Pass a bond coupon on turn 19 to prove bond cash applies only once, not per recovered turn.
      await run({
        gameState: { ...state, currentTurn: 18 },
        turn: 19,
        bondFlows: { ...flow, sovereignCouponPaidByCountry: { US: 15 } },
      });
      expect(treasuries.every((row) => row.settledThroughTurn === 19)).toBe(true);
      expect(accounts.every((row) => row.accruedThroughTurn === 19)).toBe(true);
      const usWrites = treasuryBulk.mock.calls.flatMap((call: unknown[]) =>
        (
          call[0] as {
            updateOne: {
              filter: { _id: string };
              update: { $set: { settledThroughTurn: number } };
            };
          }[]
        )
          .filter((op) => op.updateOne.filter._id === "US")
          .map((op) => op.updateOne.update.$set.settledThroughTurn)
      );
      expect(usWrites).toEqual(Array.from({ length: 17 }, (_, i) => i + 3));
      // Retired debt face (1200 -> 1000) updates debt once with zero cash change; coupon hits once at turn 19.
      expect(treasuries[0]!.debt).toBe(1000);
      expect(treasuries[0]!.cash).toBe(75);
      expect(treasuries[0]!.lastSettlement?.turn).toBe(19);
    });

    it("recovers at exactly the 24-turn cap and holds at 25 missed turns", async () => {
      const ok = fixture();
      ok.mock
        .collection("resetDepartmentAccounts")
        .bulkWrite.mockRejectedValueOnce(new Error("boom"));
      await expect(ok.run()).rejects.toThrow("boom");
      // Turn 27 means 27 - 1 - 2 = 24 missed turns (at cap).
      await ok.run({ gameState: { ...state, currentTurn: 26 }, turn: 27 });
      expect(ok.treasuries.every((row) => row.settledThroughTurn === 27)).toBe(true);
      expect(ok.accounts.every((row) => row.accruedThroughTurn === 27)).toBe(true);

      const held = fixture();
      held.mock
        .collection("resetDepartmentAccounts")
        .bulkWrite.mockRejectedValueOnce(new Error("boom"));
      await expect(held.run()).rejects.toThrow("boom");
      // Turn 28 means 28 - 1 - 2 = 25 missed turns (> cap of 24).
      await expect(
        held.run({ gameState: { ...state, currentTurn: 27 }, turn: 28 })
      ).rejects.toThrow(/skipped a turn/);
      expect(held.treasuries[0]!.settledThroughTurn).toBe(2);
      expect(held.accounts[0]!.accruedThroughTurn).toBe(1);
    });

    it("names the fault that stopped a missed-turn replay in the held-country error", async () => {
      const { mock, accounts, treasuries, run } = fixture();
      mock.collection("resetDepartmentAccounts").bulkWrite.mockRejectedValueOnce(new Error("boom"));
      await expect(run()).rejects.toThrow("boom");
      // The treasury booked turn 2 but its payment receipt is unreadable, so the
      // replay cannot pay the departments for the turn they are owed.
      Reflect.deleteProperty(treasuries[0]!, "lastPaidByClaim");
      await expect(run({ gameState: { ...state, currentTurn: 3 }, turn: 4 })).rejects.toThrow(
        /held US \(2 of 3 settled\): US: V2 cash receipt skipped a turn: US settled through 2, settling 4 \(opened at \d+\); missed-turn recovery failed with: V2 cash replay is missing its payment receipt/
      );
      // The held country keeps its books untouched; the healthy ones settle.
      expect(treasuries[0]!.settledThroughTurn).toBe(2);
      expect(accounts[0]!.accruedThroughTurn).toBe(1);
      expect(treasuries.slice(1).every((row) => row.settledThroughTurn === 4)).toBe(true);
      expect(accounts.slice(1).every((row) => row.accruedThroughTurn === 4)).toBe(true);
    });
  });
});

it("guards the opening balance and leaves transfer receipts with the payment writer", async () => {
  const { mock, treasuries, run } = fixture();
  treasuries[0]!.cash = 125;
  Object.assign(treasuries[0]!, { settledKeys: ["payment"] });
  await run();
  const writes = mock.collectionMocks.resetNationalTreasuries!.bulkWrite.mock
    .calls[0]![0] as CashWrite<ResetNationalTreasurySnapshot>[];
  const us = writes.find((op) => op.updateOne.filter._id === "US")!.updateOne;
  expect(us.filter).toMatchObject({ cash: 125 });
  expect(us.update.$set).not.toHaveProperty("settledKeys");
});
