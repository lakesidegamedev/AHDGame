import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { migration } from "./2027-01-02-turn-hotpath-indexes-v2";

describe("2027-01-02-turn-hotpath-indexes-v2", () => {
  it("creates both hotpath indexes idempotently", async () => {
    const db = createInMemoryDb();

    const dryRun = await migration.execute(db as unknown as Db, { dryRun: true });
    expect(dryRun.documentsUpdated).toBe(0);

    await migration.execute(db as unknown as Db, { dryRun: false });

    const couponIndexes = await db.collection("sovereignCouponClaims").listIndexes().toArray();
    expect(couponIndexes).toContainEqual(
      expect.objectContaining({
        name: "sovereignCouponClaims_budget_settled_due_amount",
        key: {
          budgetId: 1,
          settledTurn: 1,
          "claim.dueTurn": 1,
          order: 1,
          "claim.amountLocal": 1,
        },
      })
    );

    const corpIndexes = await db.collection("corporationHistory").listIndexes().toArray();
    expect(corpIndexes).toContainEqual(
      expect.objectContaining({
        name: "corporationHistory_turn_settledBondCouponIncome",
        key: {
          turn: 1,
          corporationId: 1,
          settledBondCouponIncome: 1,
          currencyCode: 1,
          fxRateAtWrite: 1,
        },
        partialFilterExpression: { settledBondCouponIncome: { $gt: 0 } },
      })
    );
  });
});
