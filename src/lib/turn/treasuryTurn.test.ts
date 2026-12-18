import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

let db: MockDb;
beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("federalBudget").bulkWrite.mockImplementation((ops: unknown[]) =>
    Promise.resolve({ matchedCount: ops.length, modifiedCount: ops.length })
  );
  db.collection("exchangeRates")
    .find()
    .toArray.mockResolvedValue([{ currencyCode: "CNY", rate: 1 }]);
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

function budgetDoc(overrides: Record<string, unknown>) {
  return {
    _id: "CN",
    countryId: "CN",
    gdp: 48_000, // makes per-turn slicing easy: /48
    revenue: { total: 48_000 },
    spending: { total: 0, debtInterest: 0 },
    debt: { principal: 0, interestRate: 0, ceiling: 1_000_000, ceilingLastRaisedYear: 2019 },
    debtToGdpRatio: 0,
    investorConfidence: 70,
    treasuryBalance: 0,
    ...overrides,
  };
}

function mockBudgets(docs: Record<string, unknown>[]) {
  db.collectionMocks.federalBudget.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  });
}

function accrualWrites() {
  type AccrualWrite = { filter: { _id: string }; update: { $set: Record<string, unknown> } };
  return db.collectionMocks.federalBudget.bulkWrite.mock.calls
    .flatMap(([ops]) => ops as { updateOne: AccrualWrite }[])
    .map(({ updateOne }) => updateOne)
    .filter(({ update }) => update.$set.treasuryAccrual);
}

describe("processTreasuryTurn", () => {
  it("reads only the coupon book, without holders or corporate quotes, while funded coupon cash is off", async () => {
    db.collection("bonds");
    db.collection("corporations");
    mockBudgets([budgetDoc({})]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    // Debt service prices the stock at its locked coupons in every flag
    // posture (#2089), so one projected read happens; holder arrays do not.
    expect(db.collectionMocks.bonds.find).toHaveBeenCalledTimes(1);
    const projection = (
      db.collectionMocks.bonds.find.mock.calls[0]?.[1] as { projection?: Record<string, unknown> }
    )?.projection;
    expect(projection).toMatchObject({ couponRate: 1, totalIssued: 1 });
    expect(projection).not.toHaveProperty("holders");
    expect(db.collectionMocks.corporations.find).not.toHaveBeenCalled();
  });

  it("reads budgets through the treasury projection, not as whole documents", async () => {
    mockBudgets([budgetDoc({})]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);

    const projection = (
      db.collectionMocks.federalBudget.find.mock.calls[0]?.[1] as {
        projection?: Record<string, number>;
      }
    )?.projection;
    // Every field the settle path reads.
    expect(projection).toMatchObject({
      countryId: 1,
      currencyCode: 1,
      "revenue.total": 1,
      spending: 1,
      surplus: 1,
      "debt.principal": 1,
      taxRates: 1,
      taxRatePhaseIn: 1,
      incomeTaxShares: 1,
      treasuryBalance: 1,
      treasuryCashLocal: 1,
      treasuryAccrual: 1,
      bankSovereignClaims: 1,
      sovereignCouponClaims: 1,
    });
    // The reserve-transfer receipts, department sub-ledgers and reset baselines
    // are tens of kilobytes on production budgets and nothing here reads them.
    expect(projection).not.toHaveProperty("settledKeys");
    expect(projection).not.toHaveProperty("treasuryTransferHistory");
    expect(projection).not.toHaveProperty("departmentAccounts");
    expect(projection).not.toHaveProperty("baselineSpendingByCategory");
    expect(projection).not.toHaveProperty("subhourBase");
    // Funded coupon cash is off, so the frozen-through map is not decoded.
    expect(projection).not.toHaveProperty("sovereignCouponFrozenThrough");
  });

  it("decodes the frozen-through map only when funded coupon cash is on", async () => {
    db.collection("gameConfig").findOne.mockResolvedValue({
      _id: "default",
      treasuryCashLedgerEnabled: true,
    });
    mockBudgets([budgetDoc({})]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);

    const projection = (
      db.collectionMocks.federalBudget.find.mock.calls[0]?.[1] as {
        projection?: Record<string, number>;
      }
    )?.projection;
    expect(projection).toMatchObject({ sovereignCouponFrozenThrough: 1 });
  });

  it("does NOT accrue for a country that has been dissolved", async () => {
    // A dissolved country keeps its budget doc - for history, and so a merge has
    // somewhere to stamp `mergedInto` - and this phase scans every one of them.
    // Without the registry gate an absorbed country goes on earning: a reunified
    // Germany left its predecessor shell with a treasury the merge had zeroed
    // climbing back into the billions, against an economy it no longer had a
    // single region or citizen to earn.
    db.collection("countryGameStates").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: "CN", status: "active", dissolvedTurn: null },
        { _id: "DD", status: "active", dissolvedTurn: 545 },
      ]),
    });
    mockBudgets([
      budgetDoc({ _id: "CN", countryId: "CN" }),
      budgetDoc({ _id: "DD", countryId: "DD" }),
    ]);

    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);

    const touched = accrualWrites().map(({ filter }) => filter._id);
    expect(touched).toContain("CN");
    expect(touched).not.toContain("DD");
  });

  it("credits one turn's primary surplus without touching bond-owned principal", async () => {
    mockBudgets([budgetDoc({})]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    // revenue 48_000, spending-ex-interest 0 ⇒ primary/turn = 48_000/48 = 1_000
    const upd = accrualWrites()[0]!.update.$set;
    expect(upd.treasuryBalance).toBe(1_000);
    // Cash and bond debt are separate positions (refs #1975): the phase moves
    // cash only and never rewrites the bond-owned stock.
    expect(upd).not.toHaveProperty("debt.principal");
  });

  it("does not accrue the legacy primary fiscal slice for a Cabinet-v2 country", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      resetWorldId: "world-1",
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetVersionSeeds: {
        metrics: {
          worldId: "world-1",
          revision: 3,
          sourceTurn: 1,
          completedAt: "2026-10-04T00:00:00.000Z",
          verificationHash: "metrics",
        },
        cabinet: {
          worldId: "world-1",
          revision: 8,
          sourceTurn: 1,
          completedAt: "2026-10-04T00:00:00.000Z",
          verificationHash: "cabinet",
        },
      },
    });
    mockBudgets([budgetDoc({ _id: "US", countryId: "US" })]);

    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);

    const update = accrualWrites()[0]!.update.$set;
    expect(update.treasuryBalance).toBe(0);
  });

  it("does not fabricate rounding drift on a fractional Cabinet-v2 balance when all accrual flows are zero", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      resetWorldId: "world-1",
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetVersionSeeds: {
        metrics: {
          worldId: "world-1",
          revision: 3,
          sourceTurn: 1,
          completedAt: "2026-10-04T00:00:00.000Z",
          verificationHash: "metrics",
        },
        cabinet: {
          worldId: "world-1",
          revision: 8,
          sourceTurn: 1,
          completedAt: "2026-10-04T00:00:00.000Z",
          verificationHash: "cabinet",
        },
      },
    });
    mockBudgets([budgetDoc({ _id: "US", countryId: "US", treasuryBalance: -43_781.3828125 })]);

    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);

    const update = accrualWrites()[0]!.update.$set;
    expect(update.treasuryBalance).toBe(-43_781.3828125);
    expect(update.treasuryAccrual).toMatchObject({
      cashDelta: 0,
      components: {
        revenue: 0,
        primarySpending: -0,
        debtService: 0,
        enforcement: -0,
        rounding: 0,
      },
    });
  });

  it("charges crackdown administration once per treasury turn and stops after repeal", async () => {
    mockBudgets([
      budgetDoc({
        gdp: 48_000_000,
        unionsBanned: true,
        unionEnforcementPosture: "crackdown",
        revenue: { total: 0 },
      }),
    ]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    expect(accrualWrites()[0]!.update.$set.treasuryBalance).toBe(-1_000);

    db.collectionMocks.federalBudget.bulkWrite.mockClear();
    mockBudgets([
      budgetDoc({
        gdp: 48_000_000,
        unionsBanned: false,
        unionEnforcementPosture: "crackdown",
        revenue: { total: 0 },
      }),
    ]);
    await processTreasuryTurn(11);
    expect(accrualWrites()[0]!.update.$set.treasuryBalance).toBe(0);
  });

  it("accrues debt-service on the bond stock while negative (the spiral)", async () => {
    // Cash and stock are independent (refs #1975): the spiral accrues live
    // debt-service on the bond-owned principal, never on the cash balance.
    mockBudgets([
      budgetDoc({
        treasuryBalance: -48_000,
        revenue: { total: 0 },
        debt: {
          principal: 48_000,
          interestRate: 0.05,
          ceiling: 1_000_000,
          ceilingLastRaisedYear: 2019,
        },
      }),
    ]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    const upd = accrualWrites()[0]!.update.$set;
    // primary 0; debt-service on the 48_000 stock > 0 ⇒ balance drops below -48_000.
    expect(upd.treasuryBalance).toBeLessThan(-48_000);
    expect(upd).not.toHaveProperty("debt.principal");
  });

  it("heals a null treasuryBalance to zero, then accrues this turn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // No treasuryBalance; the heal is zero, never bond debt (refs #1975).
    // Principal 0; revenue 48_000 ⇒ inits to 0 then +1_000.
    const doc = budgetDoc({});
    delete (doc as Record<string, unknown>).treasuryBalance;
    mockBudgets([doc]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    const res = await processTreasuryTurn(10);
    expect(res.countriesProcessed).toBe(1);
    const upd = accrualWrites()[0]!.update.$set;
    expect(upd.treasuryBalance).toBe(1_000);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("heals a null balance to zero, then accrues bond-stock debt service", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The heal is zero, never bond debt (refs #1975): revenue 0 with a 48_000
    // stock ⇒ debt-service pushes the healed zero below zero, and the stock
    // itself is untouched.
    const doc = budgetDoc({
      revenue: { total: 0 },
      debt: {
        principal: 48_000,
        interestRate: 0.05,
        ceiling: 1_000_000,
        ceilingLastRaisedYear: 2019,
      },
    });
    delete (doc as Record<string, unknown>).treasuryBalance;
    mockBudgets([doc]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    const upd = accrualWrites()[0]!.update.$set;
    expect(upd.treasuryBalance).toBeLessThan(0);
    expect(upd).not.toHaveProperty("debt.principal");
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("does NOT accrue interest while positive (savings flat, ex-primary)", async () => {
    mockBudgets([
      budgetDoc({
        treasuryBalance: 10_000,
        revenue: { total: 0 },
        spending: { total: 0, debtInterest: 0 },
      }),
    ]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    const upd = accrualWrites()[0]!.update.$set;
    expect(upd.treasuryBalance).toBe(10_000); // unchanged: no primary, no interest on savings
  });
});

describe("processTreasuryTurn fiscal scale", () => {
  it("measures nothing while the fiscal scale stage is off", async () => {
    db.collection("corporateSectors");
    mockBudgets([budgetDoc({})]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    expect(db.collectionMocks.corporateSectors.aggregate).not.toHaveBeenCalled();
    const projection = (
      db.collectionMocks.federalBudget.find.mock.calls[0]?.[1] as {
        projection?: Record<string, number>;
      }
    )?.projection;
    expect(projection).not.toHaveProperty("fiscalScale");
  });

  it("stores each live country's scale at stage 1 and moves no treasury cash for it", async () => {
    db.collection("gameConfig").findOne.mockResolvedValue({ _id: "default", fiscalScaleStage: 1 });
    db.collection("corporateSectors").aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: "CN", valueAdded: 5 }]),
    });
    db.collection("exchangeRates")
      .find()
      .toArray.mockResolvedValue([{ currencyCode: "CNY", rate: 2 }]);
    mockBudgets([budgetDoc({})]);
    const { processTreasuryTurn } = await import("./treasuryTurn");
    await processTreasuryTurn(10);
    const ops = db.collectionMocks.federalBudget.bulkWrite.mock.calls.flatMap(
      (call) => call[0] as { updateOne?: { update: { $set?: Record<string, unknown> } } }[]
    );
    const scaleWrite = ops.find((op) => op.updateOne?.update.$set?.fiscalScale);
    // 5 anchor at 2 local per anchor over book GDP 48,000 / 48 per turn.
    expect(scaleWrite?.updateOne?.update.$set?.fiscalScale).toMatchObject({
      turn: 10,
      scale: 0.01,
      fundedOutputLocal: 10,
    });
    expect(Object.keys(scaleWrite?.updateOne?.update.$set ?? {})).toEqual(["fiscalScale"]);
  });
});
