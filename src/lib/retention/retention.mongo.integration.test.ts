import { MongoClient, ObjectId, type Db } from "mongodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/mongodb";
import { uploadVerifiedArchive } from "@/lib/r2";
import { readStorageHealth } from "@/lib/observability/storageHealth";
import {
  REAL_MONGO_ENABLED,
  sleep,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { runRetention } from "./retention";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/r2", () => ({
  isR2ArchiveEnabled: () => true,
  uploadVerifiedArchive: vi.fn(async () => {}),
}));

const federationUri = process.env.FEDERATION_TEST_MONGO_URI;

describe.skipIf(!REAL_MONGO_ENABLED && !federationUri)(
  "retention against an isolated Mongo replica set",
  () => {
    let fixture: IsolatedMongod | null = null;
    let client: MongoClient | undefined;
    let db: Db;
    beforeAll(async () => {
      if (federationUri) {
        const address = new URL(federationUri);
        if (
          address.protocol !== "mongodb:" ||
          !["localhost", "127.0.0.1"].includes(address.hostname)
        ) {
          throw new Error("Federation qualification requires a loopback Mongo replica set");
        }
        client = new MongoClient(federationUri, { serverSelectionTimeoutMS: 5_000 });
        const hello = await client.db("admin").command({ hello: 1 });
        if (!hello.setName || !hello.isWritablePrimary) {
          throw new Error("Federation qualification requires a writable replica set");
        }
        db = client.db(`ahd_test_retention_${new ObjectId().toHexString()}`);
      } else {
        fixture = await startIsolatedMongod("ahd-test-retention-", { replicaSet: "retention" });
        const admin = fixture.client.db("admin");
        await admin.command({
          replSetInitiate: {
            _id: "retention",
            members: [{ _id: 0, host: new URL(fixture.uri).host }],
          },
        });
        const deadline = Date.now() + 10_000;
        while (!(await admin.command({ hello: 1 })).isWritablePrimary) {
          if (Date.now() >= deadline) throw new Error("Mongo replica set never became writable");
          await sleep(100);
        }
        db = fixture.db;
      }
      vi.mocked(getDb).mockResolvedValue(db);
      await db.collection<{ _id: string; currentTurn: number }>("gameState").insertOne({
        _id: "current",
        currentTurn: 3000,
      });
    }, 35_000);
    afterAll(async () => {
      if (client) {
        try {
          await db?.dropDatabase();
        } finally {
          await client.close();
        }
      }
      await stopIsolatedMongod(fixture);
    }, 25_000);

    it.each([
      ["corporationHistory", "corporationId", 5, 1],
      ["portfolioHistory", "characterId", 1, 5],
    ])(
      "preserves every tied extremum and singleton in %s",
      async (name, groupField, anchor, old) => {
        const group = new ObjectId();
        const col = db.collection<{ value: number; turn: number }>(name);
        await col.insertMany([
          { [groupField]: group, turn: anchor, value: 10 },
          { [groupField]: group, turn: anchor, value: 20 },
          { [groupField]: group, turn: old, value: 30 },
          { [groupField]: new ObjectId(), turn: old, value: 40 },
        ]);
        const result = await runRetention({ dryRun: false, collections: [name] });
        expect(result.results[0]).toMatchObject({
          matchCount: 4,
          guardProtectedCount: 3,
          archivedCount: 1,
          deletedCount: 1,
        });
        expect((await col.distinct("value")).sort((a, b) => a - b)).toEqual([10, 20, 40]);
        expect(await col.countDocuments({})).toBe(3);
      }
    );

    it("prunes only recordedAt dates strictly before the live window", async () => {
      const cutoff = Date.now() - 90 * 86_400_000;
      const col = db.collection("primarySnapshots");
      const old = new ObjectId();
      await col.insertMany([
        { _id: old, recordedAt: new Date(cutoff - 86_400_000) },
        { recordedAt: new Date(cutoff + 86_400_000) },
        { recordedAt: "legacy" },
        { turn: 1 },
      ]);
      vi.mocked(uploadVerifiedArchive).mockRejectedValueOnce(new Error("HEAD verification failed"));
      const failed = await runRetention({ dryRun: false, collections: ["primarySnapshots"] });
      expect(failed.results[0].error).toBe("HEAD verification failed");
      expect(await col.countDocuments({})).toBe(4);

      const passed = await runRetention({ dryRun: false, collections: ["primarySnapshots"] });
      expect(passed.results[0]).toMatchObject({ archivedCount: 1, deletedCount: 1 });
      expect(await col.findOne({ _id: old })).toBeNull();
      const health = await readStorageHealth(db);
      expect(health.collections).toContainEqual(
        expect.objectContaining({
          name: "primarySnapshots",
          documentCount: 3,
          storageMb: expect.any(Number),
        })
      );
      expect(health.mongoDisk.freeMb).toBeGreaterThan(0);
    });
  }
);
