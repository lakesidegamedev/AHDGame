import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { applySettlementPayouts } from "./applySettlementPayouts";

describe("atomic estate payouts", () => {
  it("rolls back a landed credit on interruption and can retry exactly once", async () => {
    const f = createTransactionalMemoryDb();
    const estate = new ObjectId(),
      a = new ObjectId(),
      b = new ObjectId();
    f.memory.seed("corporations", [{ _id: estate, liquidCapital: 100 }]);
    f.memory.seed("characters", [
      { _id: a, cashOnHand: 0 },
      { _id: b, cashOnHand: 0 },
    ]);
    const close = (db: typeof f.db) =>
      withSessionDb(db, async (tx) => {
        const corp = await tx.collection("corporations").findOne({ _id: estate });
        if (!corp) return false;
        await applySettlementPayouts(
          tx.collection("characters"),
          [a, b].map((_id) => ({
            updateOne: { filter: { _id }, update: { $inc: { cashOnHand: 50 } } },
          }))
        );
        await tx.collection("corporations").deleteOne({ _id: estate });
        return true;
      });
    const fault = withInjectedCrash(f.memory, {
      collection: "characters",
      op: "bulkWrite",
      onCall: 1,
      afterWrite: true,
    });
    await expect(close(fault.db)).rejects.toThrow();
    expect((await f.db.collection("characters").findOne({ _id: a }))?.cashOnHand).toBe(0);
    expect(await Promise.all([close(f.db), close(f.db)])).toEqual([true, false]);
    expect((await f.db.collection("characters").findOne({ _id: a }))?.cashOnHand).toBe(50);
    expect((await f.db.collection("characters").findOne({ _id: b }))?.cashOnHand).toBe(50);
  });
  it("retains the estate and reverses other credits when any recipient is missing", async () => {
    const f = createTransactionalMemoryDb(),
      a = new ObjectId(),
      gone = new ObjectId();
    f.memory.seed("characters", [{ _id: a, cashOnHand: 0 }]);
    await expect(
      withSessionDb(f.db, (tx) =>
        applySettlementPayouts(
          tx.collection("characters"),
          [a, gone].map((_id) => ({
            updateOne: { filter: { _id }, update: { $inc: { cashOnHand: 50 } } },
          }))
        )
      )
    ).rejects.toThrow(/missing|represent/);
    expect((await f.db.collection("characters").findOne({ _id: a }))?.cashOnHand).toBe(0);
  });
  it("refuses a nominal 100 credit that would mutate a huge balance by 128", async () => {
    const f = createTransactionalMemoryDb(),
      a = new ObjectId();
    const balance = 2 ** 59;
    f.memory.seed("characters", [{ _id: a, cashOnHand: balance }]);
    await expect(
      withSessionDb(f.db, (tx) =>
        applySettlementPayouts(tx.collection("characters"), [
          { updateOne: { filter: { _id: a }, update: { $inc: { cashOnHand: 100 } } } },
        ])
      )
    ).rejects.toThrow(/represent/);
    expect((await f.db.collection("characters").findOne({ _id: a }))?.cashOnHand).toBe(balance);
  });
});
