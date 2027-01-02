import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { migration } from "./2027-01-02-treasury-bond-perf-indexes";

describe("2027-01-02-treasury-bond-perf-indexes", () => {
  it("creates the recovery index, backfills legacy coupon batch kind/turn, and stamps applied zero-projection batches idempotently", async () => {
    const db = createInMemoryDb();
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    db.seed("bankMoneyMoves", [
      {
        _id: "sovereign-coupon-batch:old:debt:12",
        status: "applied",
        projectionsCompletedAt: createdAt,
        event: { meta: { claimIds: "old" } },
      },
      {
        _id: "sovereign-coupon-batch:US:5",
        kind: "sovereign_coupon_funded_batch_payout",
        turn: 5,
        status: "applied",
        projections: [],
        createdAt,
      },
      {
        _id: "sovereign-coupon-batch:FR:6",
        kind: "sovereign_coupon_funded_batch_payout",
        turn: 6,
        status: "applied",
        projections: [{ applied: false }],
      },
      {
        _id: "sovereign-coupon-batch:UK:7",
        kind: "sovereign_coupon_funded_batch_payout",
        turn: 7,
        status: "partial",
        projections: [],
      },
    ]);

    const dryRun = await migration.execute(db as unknown as Db, { dryRun: true });
    expect(dryRun.documentsUpdated).toBe(0);
    expect(db.collection("bankMoneyMoves").docs[0].kind).toBeUndefined();
    expect(db.collection("bankMoneyMoves").docs[1].projectionsCompletedAt).toBeUndefined();

    const applied = await migration.execute(db as unknown as Db, { dryRun: false });
    expect(applied.documentsUpdated).toBe(3);

    const moves = db.collection("bankMoneyMoves").docs;
    expect(moves[0]).toMatchObject({
      kind: "sovereign_coupon_funded_batch_payout",
      turn: 12,
    });
    expect(moves[1].projectionsCompletedAt).toEqual(createdAt);
    expect(moves[2].projectionsCompletedAt).toBeUndefined();
    expect(moves[3].projectionsCompletedAt).toBeUndefined();

    const indexes = await db.collection("federalBudget").listIndexes().toArray();
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: "federalBudget_lastDefaultTurn_crisisChoice",
        key: { lastDefaultTurn: 1, crisisChoice: 1 },
        partialFilterExpression: { crisisChoice: { $in: ["repudiate", "restructure"] } },
      })
    );

    const rerun = await migration.execute(db as unknown as Db, { dryRun: false });
    expect(rerun.documentsUpdated).toBe(1);
  });
});
