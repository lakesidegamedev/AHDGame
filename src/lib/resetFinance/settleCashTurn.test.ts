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
    update: { $set: Partial<T> };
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
  it("halts discretionary deliveries with opening cash, pays the statutory family and restores only future supply", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { treasuries, accounts, budgets, run } = fixture();
      Object.assign(budgets[0]!, { _id: "federal", countryId: undefined });
      for (const treasury of treasuries) treasury.settledThroughTurn = 39;
      for (const account of accounts) account.accruedThroughTurn = 39;
      const us = accounts[0]!;
      us.familyAnnualDemand.L16 = 480;
      us.annualAuthority += 480;
      us.balance = 100;
      const at = (turn: number) => run({ gameState: { ...state, currentTurn: turn - 1 }, turn });
      await at(40);
      expect(us.lastProgramDelivery.L18).toEqual({
        requested: 0,
        outlaid: 0,
        implementationFactor: 0,
      });
      expect(us.lastProgramDelivery.L16?.outlaid).toBe(10);
      expect(us.unpaidAuthority).toBe(0);
      expect(us.balance).toBe(100);
      const frozen = structuredClone(us);
      await at(40);
      expect(us).toEqual(frozen);
      Object.assign(budgets[0]!, {
        legislativeSupply: {
          revision: 1,
          grants: [
            {
              periodStart: 40,
              effectiveTurn: 41,
              through: 87,
              kind: "annual",
              billId: "approved",
              lines: [{ programId: "L18", percent: 50 }],
            },
          ],
        },
      });
      us.programAllocationPercents.L18 = 200;
      await at(41);
      expect(us.lastProgramDelivery.L18).toEqual({
        requested: 5,
        outlaid: 5,
        implementationFactor: 0.5,
        metricEffectMultiplier: expect.closeTo(7 / 12, 8),
      });
      expect(us.lastProgramDelivery.L16?.outlaid).toBe(10);
      expect(us.unpaidAuthority).toBe(0);
      for (const [turn, percent, strength] of [
        [42, 150, 1.25],
        [43, 200, 4 / 3],
        [44, 100, 1],
      ] as const) {
        Object.assign(budgets[0]!, {
          legislativeSupply: {
            revision: turn,
            grants: [
              {
                periodStart: 40,
                effectiveTurn: turn,
                through: 87,
                kind: "annual",
                packageId: "labor-hhs-education",
                billId: String(turn),
                lines: [{ programId: "L18", percent }],
              },
            ],
          },
        });
        us.programAllocationPercents.L18 = 100;
        await at(turn);
        const service = us.lastProgramDelivery.L18!;
        expect(service.outlaid).toBe(percent / 10);
        expect(service.implementationFactor).toBe(1);
        expect(service.metricEffectMultiplier ?? service.implementationFactor).toBeCloseTo(
          strength
        );
        expect(us.lastProgramDelivery.L16).toMatchObject({ outlaid: 10, implementationFactor: 1 });
        expect(us.lastProgramDelivery.L16).not.toHaveProperty("metricEffectMultiplier");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("uses the frozen sovereign supply receipt after an interrupted department write", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const { mock, treasuries, accounts, budgets, run } = fixture();
      for (const treasury of treasuries) treasury.settledThroughTurn = 39;
      for (const account of accounts) account.accruedThroughTurn = 39;
      accounts[0]!.balance = 100;
      const at = () => run({ gameState: { ...state, currentTurn: 39 }, turn: 40 });
      mock
        .collection("resetDepartmentAccounts")
        .bulkWrite.mockRejectedValueOnce(new Error("interrupted"));
      await expect(at()).rejects.toThrow("interrupted");
      const closedCash = structuredClone(treasuries[0]);
      Object.assign(budgets[0]!, {
        legislativeSupply: {
          revision: 1,
          grants: [
            {
              periodStart: 40,
              effectiveTurn: 40,
              through: 87,
              kind: "annual",
              billId: "later",
              lines: [],
            },
          ],
        },
      });
      await at();
      expect(accounts[0]!.lastProgramDelivery.L18?.outlaid).toBe(0);
      expect(accounts[0]!.balance).toBe(100);
      expect(treasuries[0]).toEqual(closedCash);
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
});
