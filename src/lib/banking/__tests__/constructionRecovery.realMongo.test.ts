import { BSON, ObjectId, type Document } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { applyProtectedProjection } from "../projectionSettlement";
import { resumeSettlement } from "../settlementJournal";

it.skipIf(!REAL_MONGO_ENABLED)(
  "recovers a frozen construction book in order with shared acknowledgements",
  async () => {
    const mongo = await startIsolatedMongod("ahd-construction-recovery-", {
      monitorCommands: true,
    });
    try {
      const { db, client } = mongo;
      const loans = db.collection<{ _id: string; paid: number; status: string }>("bankLoans");
      const banks = db.collection<{ _id: string; closed: number }>("corporations");
      const journal = db.collection<Document & { _id: string }>("bankMoneyMoves");
      const key = "construction-book";
      const count = 478;
      const input = Array.from({ length: count }, (_, i) => ({
        _id: "loan-" + i,
        paid: 0,
        status: "current",
      }));
      await loans.insertMany(input);
      await banks.insertOne({ _id: "bank", closed: 0 });
      const projections = [
        ...input.map(({ _id }) => ({
          collection: "bankLoans",
          filter: { _id, status: "current" },
          update: { $inc: { paid: 10 } },
          note: "loan",
        })),
        {
          collection: "corporations",
          filter: { _id: "bank" },
          update: { $inc: { closed: 1 } },
          note: "bank",
        },
      ].map((projection) => ({
        receiptProtocol: "protected_v1",
        collection: projection.collection,
        note: projection.note,
        applied: false,
        claimedAt: null,
        appliedAt: null,
        projection,
      }));
      await journal.insertOne({
        _id: key,
        kind: "loan_service_construction_batch",
        turn: 2,
        currency: "USD",
        status: "partial",
        genericMoneyMoveVersion: 2,
        legs: [],
        projections,
      });
      let commands = 0,
        bytes = 0,
        reads = 0;
      client.on("commandStarted", ({ command }) => {
        commands++;
        if (command.find === "bankMoneyMoves") reads++;
      });
      client.on("commandSucceeded", ({ reply }) => {
        bytes += BSON.calculateObjectSize(reply as Document);
      });
      const result = await resumeSettlement(db, key);
      expect(result.status).toBe("applied");
      expect(result.newlyAppliedProjections).toEqual(input.map((_, i) => i).concat(count));
      const metrics = { commands, bytes, reads };
      process.stdout.write(JSON.stringify(metrics) + "\n");
      expect(
        await loans.countDocuments({ paid: 10, pendingSettlementProjection: { $exists: false } })
      ).toBe(count);
      expect((await banks.findOne({ _id: "bank" }))?.closed).toBe(1);
      expect((await journal.findOne({ _id: key }))?.projectionsCompletedAt).toBeInstanceOf(Date);
      expect(metrics.reads).toBeLessThan(20);
      expect(metrics.commands).toBeLessThan(count + 40);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  90000
);

it.skipIf(!REAL_MONGO_ENABLED).each(["guard failure", "write error"])(
  "stops at a %s and recovers without repeating a payment",
  async (failure) => {
    const mongo = await startIsolatedMongod("ahd-guarded-book-");
    try {
      const { db } = mongo;
      const loans = db.collection("bankLoans");
      const journal = db.collection<Document & { _id: string }>("bankMoneyMoves");
      const ids = [new ObjectId(), new ObjectId(), new ObjectId()];
      const interrupted = failure === "write error";
      await loans.insertMany(
        ids.map((_id, i) => ({
          _id,
          paid: interrupted && i === 1 ? "invalid" : 0,
          current: interrupted || i !== 1,
        }))
      );
      const key = "interrupted-book";
      const projections = ids.map((id) => ({
        receiptProtocol: "protected_v1",
        collection: "bankLoans",
        note: "payment",
        applied: false,
        claimedAt: null,
        appliedAt: null,
        projection: {
          collection: "bankLoans",
          filter: { _id: { $oid: id.toHexString() }, current: true },
          update: { $inc: { paid: 10 } },
          note: "payment",
        },
      }));
      await journal.insertOne({
        _id: key,
        kind: "loan_service_construction_batch",
        turn: 3,
        currency: "USD",
        status: "partial",
        genericMoneyMoveVersion: 2,
        legs: [],
        projections,
      });
      if (interrupted) {
        // A failure before the shared acknowledgement must leave the
        // earlier delivery's receipt on the target for the next recovery.
        await expect(resumeSettlement(db, key)).rejects.toThrow("non-numeric");
        expect((await loans.findOne({ _id: ids[0] }))?.pendingSettlementProjection).toMatchObject({
          key,
          index: 0,
        });
      } else {
        const result = await resumeSettlement(db, key);
        expect(result.status).toBe("partial");
        expect(result.appliedProjections).toEqual([0]);
      }
      const rows = () =>
        loans.find({}).sort({ _id: 1 }).project<{ paid: number | string }>({ paid: 1 }).toArray();
      expect((await rows()).map((row) => row.paid)).toEqual([10, interrupted ? "invalid" : 0, 0]);
      const record = await journal.findOne({ _id: key });
      expect(record?.projections[2].claimedAt).toBeInstanceOf(Date);
      expect(record?.projections[2].applied).toBe(false);
      await loans.updateOne({ _id: ids[1] }, { $set: { current: true, paid: 0 } });
      const replay = await resumeSettlement(db, key);
      expect(replay.status).toBe("applied");
      expect(replay.newlyAppliedProjections).toEqual([1, 2]);
      expect((await resumeSettlement(db, key)).newlyAppliedProjections).toEqual([]);
      expect((await rows()).map((row) => row.paid)).toEqual([10, 10, 10]);
      expect(await loans.countDocuments({ pendingSettlementProjection: { $exists: true } })).toBe(
        0
      );
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  60000
);

it.skipIf(!REAL_MONGO_ENABLED)(
  "reads the exact frozen projection and keeps legacy target proof available",
  async () => {
    const mongo = await startIsolatedMongod("ahd-projection-slot-");
    try {
      const { db } = mongo;
      const key = "test-slots";
      const loans = db.collection<Document & { _id: string }>("bankLoans");
      const journal = db.collection<Document & { _id: string }>("bankMoneyMoves");
      await loans.insertOne({ _id: "one", paid: 10, settledKeys: [key + "#1"] });
      const projection = {
        collection: "bankLoans",
        note: "loan",
        filter: { _id: "one" },
        update: { $inc: { paid: 10 } },
      };
      await journal.insertOne({
        _id: key,
        status: "partial",
        projections: [
          { applied: false, projection: { ...projection, filter: { _id: "other" } } },
          { applied: false, projection },
        ],
      });
      for (const index of [-1, 0, 2]) {
        expect((await applyProtectedProjection(db, key, index, projection)).ok).toBe(false);
      }
      expect(await applyProtectedProjection(db, key, 1, projection)).toEqual({
        ok: true,
        newlyApplied: false,
      });
      expect((await loans.findOne({ _id: "one" }))?.paid).toBe(10);
      const saved = await journal.findOne({ _id: key });
      expect(saved?.projections.map((row: { applied: boolean }) => row.applied)).toEqual([
        false,
        true,
      ]);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);
