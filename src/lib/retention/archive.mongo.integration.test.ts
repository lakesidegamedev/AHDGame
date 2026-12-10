import { gunzipSync } from "node:zlib";
import { BSON, Double, Int32, Long, ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { uploadVerifiedArchive } from "@/lib/r2";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { archiveDocs } from "./archive";
import { archivedDeletionFilter } from "./rules/archivedDeletionFilter";

vi.mock("@/lib/r2", () => ({ uploadVerifiedArchive: vi.fn(async () => {}) }));

describe.skipIf(!REAL_MONGO_ENABLED)("verified BSON retention archives", () => {
  it("preserves nested BSON numeric types and retains a concurrently retyped row", async () => {
    const fixture = await startIsolatedMongod("ahd-test-archive-bson-");
    try {
      const col = fixture.db.collection("portfolioHistory");
      const changedId = new ObjectId();
      const nested = { values: [new Double(1), Long.fromNumber(2)] };
      await col.insertMany([
        { _id: changedId, nested },
        { _id: new ObjectId(), nested },
      ]);
      const rows = await col.find({}, { promoteValues: false }).toArray();
      for (const maxRows of [undefined, 2]) {
        const onArchivedBatch = vi.fn(async () => {});
        await archiveDocs({
          db: fixture.db,
          dbName: fixture.db.databaseName,
          collection: "portfolioHistory",
          filter: {},
          cutoff: 2,
          stamp: "bson-fixture",
          maxRows,
          onArchivedBatch,
        });
        expect(onArchivedBatch).toHaveBeenCalledWith(rows);
        const upload = vi.mocked(uploadVerifiedArchive).mock.lastCall;
        expect(upload).toBeDefined();
        if (!upload) throw new Error("Expected a verified archive upload");
        expect(gunzipSync(upload[1]).toString().trimEnd().split("\n")).toEqual(
          rows.map((row) => BSON.EJSON.stringify(row, { relaxed: false }))
        );
      }
      await col.updateOne({ _id: changedId }, { $set: { "nested.values.0": new Int32(1) } });
      const wide = {
        _id: new ObjectId(),
        values: Array.from({ length: 10_000 }, () => new Int32(1)),
      };
      await col.insertOne(wide);
      const result = await col.deleteMany(archivedDeletionFilter({}, [wide, ...rows]));
      expect(result.deletedCount).toBe(1);
      expect(await col.findOne({ _id: changedId }, { promoteValues: false })).toMatchObject({
        _id: changedId,
        nested: { values: [new Int32(1), Long.fromNumber(2)] },
      });
      expect(await col.countDocuments({ _id: wide._id })).toBe(1);
    } finally {
      await stopIsolatedMongod(fixture);
    }
  });
});
