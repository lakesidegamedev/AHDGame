import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { TreasuryCashContext } from "@/lib/nationalization/treasuryLedger";
import { settleMonopolyChargeReceipts } from "./monopolyChargeReceipts";

vi.mock("@/lib/db/runRequiredTransaction", () => ({
  runRequiredTransaction: async (body: (session: object) => unknown) => body({}),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const now = new Date("2026-10-31T12:00:00Z");

function fixture() {
  const { memory } = createTransactionalMemoryDb();
  const budget = (countryId: string, extra = {}) => ({
    _id: countryId,
    countryId,
    treasuryBalance: 10,
    treasuryCashLocal: 10,
    ...extra,
  });
  memory.seed("federalBudget", [budget("US"), budget("UK", { monopolyChargeReceiptsLocal: 7 })]);
  const context = {
    preset: "2019-default",
    rates: new Map([["USD", 1]]),
    treasuryCurrencies: new Map([["US", "USD"]]),
    resetTreasuryTargets: null,
  } as unknown as TreasuryCashContext;
  return { memory, db: memory as unknown as Db, context };
}

describe("settleMonopolyChargeReceipts", () => {
  const totals = new Map([["US", { charged: 100, paidToRivals: 30 }]]);

  it("credits what rivals did not receive, once per turn, and balances the ledger", async () => {
    const { memory, db, context } = fixture();
    await settleMonopolyChargeReceipts(db, totals, 4, now, context);
    await settleMonopolyChargeReceipts(db, totals, 4, now, context);
    const us = memory.collection("federalBudget").docs.find((row) => row._id === "US")!;
    const received = us.monopolyChargeReceiptsLocal as number;
    expect(received).toBeGreaterThan(0);
    expect(us.treasuryCashLocal).toBeCloseTo(10 + received, 6);
    expect(us.treasuryBalance).toBeCloseTo(10 + received, 6);
    const entries = memory.collection("ledgerEntries").docs;
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      const legs = entry.legs as { anchorAmount: number }[];
      expect(legs.reduce((sum, leg) => sum + leg.anchorAmount, 0)).toBe(0);
      expect(legs[0].anchorAmount).toBe(70);
    }
  });

  it("clears last turn's figure where no charge was taken", async () => {
    const { memory, db, context } = fixture();
    await settleMonopolyChargeReceipts(db, totals, 4, now, context);
    const uk = memory.collection("federalBudget").docs.find((row) => row._id === "UK")!;
    expect(uk).toMatchObject({ monopolyChargeReceiptsLocal: 0, treasuryCashLocal: 10 });
  });

  it("records how angry voters are at dominant companies, charge or no charge", async () => {
    const { memory, db, context } = fixture();
    const angry = new Map([
      ["US", { charged: 100, paidToRivals: 30, sales: 200, angerSales: 6_000 }],
      ["UK", { charged: 0, paidToRivals: 0, sales: 100, angerSales: 500 }],
    ]);
    await settleMonopolyChargeReceipts(db, angry, 4, now, context);
    const budgets = memory.collection("federalBudget").docs;
    expect(budgets.find((row) => row._id === "US")).toMatchObject({ marketPowerPressure: 30 });
    expect(budgets.find((row) => row._id === "UK")).toMatchObject({
      marketPowerPressure: 5,
      treasuryCashLocal: 10,
    });
  });
});
