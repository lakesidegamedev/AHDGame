import { fetchActivityLog } from "@/lib/admin/activityLog";
import { cleanActionArchiveObjects } from "./actionArchiveCleanup";
import {
  actionArchiveReceiptsCollection,
  actionLogArchivesCollection,
} from "@/lib/db/repositories/actionLogArchives";
import {
  countActionHistory,
  eraseActionHistory,
  readActionHistory,
  stampActionHistoryDeleted,
} from "@/lib/db/repositories/actionHistory";
import { actionArchiveKey, archiveOldActionLogs, decodeActionArchive } from "./actionLogs";
import { gunzipSync } from "node:zlib";
import { BSON, Double, MongoClient, ObjectId, type Db } from "mongodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/mongodb";
import {
  deleteRetentionArchiveObjects,
  uploadVerifiedArchive,
  hasRetentionCommitWitness,
} from "@/lib/r2";
import { readStorageHealth } from "@/lib/observability/storageHealth";
import { DOWNSAMPLE_RETENTION_INDEXES } from "@/lib/admin/seed/indexes/retention";
import {
  REAL_MONGO_ENABLED,
  sleep,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { runRetention } from "./retention";
import { selectGuardedHistory } from "./historyGuards";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/r2", () => ({
  isR2ArchiveEnabled: () => true,
  uploadVerifiedArchive: vi.fn(async () => {}),
  deleteRetentionArchiveObjects: vi.fn(async () => {}),
  hasRetentionCommitWitness: vi.fn(async () => false),
  retentionArchiveLocation: vi.fn((key: string) => ({
    endpoint: "https://example.invalid",
    bucket: "synthetic",
    key: "scoped/" + key,
  })),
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
        const col = db.collection<{ value: number; turn?: number | null }>(name);
        await col.createIndex(
          groupField === "corporationId" ? { corporationId: 1, turn: -1 } : { characterId: 1 }
        );
        await col.insertMany([
          { [groupField]: group, turn: anchor, value: 10 },
          { [groupField]: group, turn: anchor, value: 20 },
          { [groupField]: group, turn: old, value: 30 },
          { [groupField]: new ObjectId(), turn: old, value: 40 },
          { turn: old, value: 50 },
          { [groupField]: null, turn: old, value: 60 },
          { [groupField]: group, turn: null, value: 70 },
          { [groupField]: group, value: 80 },
        ]);
        const selection = await selectGuardedHistory(
          col,
          { groupField, kind: groupField === "corporationId" ? "MAX_PER_GROUP" : "MIN_PER_GROUP" },
          "turn",
          3000 - 168,
          1
        );
        expect(selection.ids).toHaveLength(1);
        expect(await col.findOne({ _id: selection.ids[0] })).toMatchObject({ value: 30 });
        const result = await runRetention({ dryRun: false, collections: [name] });
        expect(result.results[0]).toMatchObject({
          matchCount: 4,
          guardProtectedCount: 3,
          archivedCount: 1,
          deletedCount: 1,
        });
        expect((await col.distinct("value")).sort((a, b) => a - b)).toEqual([
          10, 20, 40, 50, 60, 70, 80,
        ]);
        expect(await col.countDocuments({})).toBe(7);
      }
    );

    it("replays an interrupted downsample without re-archiving verified survivors", async () => {
      const state = db.collection<{ _id: string; currentTurn: number }>("gameState");
      const col = db.collection("indexFundSnapshots");
      const opts = { dryRun: false, collections: ["indexFundSnapshots"] };
      const legacy = [6, 12, 18, 24, 30, 31];
      const { keys, options } = DOWNSAMPLE_RETENTION_INDEXES.find(
        (index) => index.collection === "indexFundSnapshots"
      )!;
      await col.createIndex(keys, options);
      const originalState = await state.findOne({ _id: "current" });
      if (!originalState) throw new Error("Missing test world state");
      await state.updateOne({ _id: "current" }, { $set: { currentTurn: 108 } });
      try {
        const detail = "a".repeat(2_100_000);
        await col.insertMany([
          ...legacy.map((turn) => ({ turn })),
          { turn: 36, nav: new Double(1), detail },
          { turn: 37, nav: new Double(1), detail },
          { turn: 38 },
        ]);
        const transition = await runRetention(opts);
        expect(transition.results[0]).toMatchObject({ protectedBeforeTurn: 36, matchCount: 0 });
        await state.updateOne({ _id: "current" }, { $set: { currentTurn: 110 } });

        let interruptedKey: string | undefined;
        vi.mocked(uploadVerifiedArchive)
          .mockImplementationOnce(async (_key, payload) => {
            const archived = BSON.EJSON.parse(gunzipSync(payload).toString("utf8"), {
              relaxed: false,
            });
            expect(archived.nav).toBeInstanceOf(Double);
            expect(Number(archived.turn)).toBe(36);
          })
          .mockImplementationOnce(async (key) => {
            interruptedKey = key;
            throw new Error("Second part verification interrupted");
          });
        const failed = await runRetention(opts);
        expect(failed.results[0]).toMatchObject({
          archivedCount: 1,
          deletedCount: 0,
          error: "Second part verification interrupted",
        });
        const [verifiedKey] = failed.results[0].archiveKeys ?? [];
        expect(verifiedKey).toContain("sha256-");
        expect((await col.findOne({ turn: 36 }))?.retentionArchiveKey).toBe(verifiedKey);
        expect(await col.countDocuments({})).toBe(legacy.length + 3);

        const retry = await runRetention(opts);
        expect(retry.results[0]).toMatchObject({
          archivedCount: 1,
          deletedCount: 1,
          archiveKeys: [interruptedKey],
        });
        expect(retry.results[0].error).toBeUndefined();
        expect((await col.distinct("turn")).sort((a, b) => a - b)).toEqual([...legacy, 36, 38]);
      } finally {
        await state.updateOne(
          { _id: "current" },
          { $set: { currentTurn: originalState.currentTurn } }
        );
      }
    });

    it("keeps a row that became the latest while its archive was uploaded", async () => {
      const col = db.collection("corporationHistory");
      const corporationId = new ObjectId();
      const { insertedIds } = await col.insertMany([
        { corporationId, turn: 1 },
        { corporationId, turn: 2 },
      ]);
      vi.mocked(uploadVerifiedArchive).mockImplementationOnce(async () => {
        await col.deleteOne({ _id: insertedIds[1] });
      });
      const result = await runRetention({ dryRun: false, collections: ["corporationHistory"] });
      expect(result.results[0]).toMatchObject({ archivedCount: 1, deletedCount: 0 });
      expect(await col.findOne({ _id: insertedIds[0] })).toBeTruthy();
    });

    it("stops a verified guarded batch when a turn starts before deletion", async () => {
      const state = db.collection<{ _id: string; isProcessing?: boolean }>("gameState");
      const col = db.collection("corporationHistory");
      const corporationId = new ObjectId();
      const { insertedIds } = await col.insertMany([
        { corporationId, turn: 1 },
        { corporationId, turn: 2 },
      ]);
      vi.mocked(uploadVerifiedArchive).mockImplementationOnce(async () => {
        await state.updateOne({ _id: "current" }, { $set: { isProcessing: true } });
      });
      try {
        const result = await runRetention({ dryRun: false, collections: ["corporationHistory"] });
        expect(result.results[0]).toMatchObject({ skipped: "turn-processing" });
        expect(result.results[0].error).toBeUndefined();
        expect(await col.findOne({ _id: insertedIds[0] })).toBeTruthy();
      } finally {
        await state.updateOne({ _id: "current" }, { $unset: { isProcessing: "" } });
      }
    });

    it("moves active action rows to one verified archive and preserves exact historical queries", async () => {
      const col = db.collection("actionLogs");
      const characterId = new ObjectId();
      const userId = new ObjectId();
      const createdAt = new Date(Date.now() - 40 * 86_400_000);
      const rows = Array.from({ length: 10 }, (_, n) => ({
        _id: new ObjectId(),
        characterId,
        userId,
        characterName: "Synthetic C",
        username: "Synthetic U",
        createdAt: new Date(createdAt.getTime() + n * 1000),
        turn: 1 + (n % 2),
        actionType: "campaign",
        actionCost: 1,
        targetState: "Synthetic",
        result: {
          success: true,
          message: `Synthetic message ${n}`,
          detail: "a".repeat(90),
          exactOne: new Double(1),
        },
      }));
      await col.insertMany(rows);
      await col.insertOne({ ...rows[0], _id: new ObjectId(), createdAt: new Date(), turn: 3000 });
      const opts = { now: Date.now(), cutoff: 2800, dryRun: false };
      vi.mocked(uploadVerifiedArchive).mockRejectedValueOnce(new Error("HEAD verification failed"));
      await expect(archiveOldActionLogs(db, opts)).rejects.toThrow("HEAD verification failed");
      expect(await col.countDocuments({ characterId })).toBe(11);
      expect(
        await actionLogArchivesCollection(db).countDocuments({
          characterId,
          key: { $exists: true },
        })
      ).toBe(0);
      let stored: Buffer | undefined;
      vi.mocked(uploadVerifiedArchive).mockImplementationOnce(async (_path, payload) => {
        stored = payload;
      });

      const compacted = await archiveOldActionLogs(db, opts);
      expect(compacted).toMatchObject({ candidates: 10, deleted: 10 });
      expect(compacted.reclaimedBytes).toBeGreaterThan(1000);
      expect(await col.countDocuments({ characterId })).toBe(1);
      const manifest = await actionLogArchivesCollection(db).findOne({
        characterId,
        key: { $exists: true },
      });
      expect(manifest?.events).toHaveLength(10);
      expect(manifest?.events[0]).not.toHaveProperty("targetState");
      expect(manifest?.events[0].result).not.toHaveProperty("detail");
      expect(decodeActionArchive(stored!, manifest!.key!).map((row) => row.result.detail)).toEqual(
        rows.map((row) => row.result.detail)
      );
      expect(decodeActionArchive(stored!, manifest!.key)[0].result.exactOne).toBeInstanceOf(Double);
      expect(await countActionHistory(db, { characterId, actionType: "campaign" })).toBe(11);
      const history = await readActionHistory(
        db,
        { userId, _id: { $lt: rows[9]._id }, createdAt: { $gte: createdAt } },
        [{ $sort: { _id: -1 } }, { $limit: 2 }]
      );
      expect(history.map((row) => row.result.message)).toEqual([
        "Synthetic message 8",
        "Synthetic message 7",
      ]);
      const page = await fetchActivityLog(db, {
        type: "game_action",
        search: "Synthetic C",
        characterId,
        cursor: rows[9]._id.toHexString(),
        limit: 2,
      });
      expect(page.events.map((row) => row._id)).toEqual([rows[8]._id, rows[7]._id]);
      expect(page.hasMore).toBe(true);
      const timeline = await readActionHistory(db, { characterId }, [
        { $group: { _id: "$turn", first: { $min: "$createdAt" } } },
        { $sort: { _id: 1 } },
      ]);
      expect(timeline.slice(0, 2).map((row) => row.first)).toEqual([
        rows[0].createdAt,
        rows[1].createdAt,
      ]);
      expect((await archiveOldActionLogs(db, opts)).deleted).toBe(0);

      await stampActionHistoryDeleted(db, characterId, {
        characterName: "Renamed",
        username: "Synthetic U",
        characterDeletedAt: new Date(),
      });
      expect(await countActionHistory(db, { characterId, characterName: "Renamed" })).toBe(11);
      await eraseActionHistory(db, { characterId });
      expect(await countActionHistory(db, { characterId })).toBe(0);
      expect(await actionLogArchivesCollection(db).countDocuments({ characterId })).toBe(0);
    });

    it("cannot republish archive history if a retirement removes rows during upload", async () => {
      const col = db.collection("actionLogs");
      const characterId = new ObjectId();
      const userId = new ObjectId();
      await col.insertMany(
        Array.from({ length: 8 }, () => ({
          characterId,
          userId,
          createdAt: new Date(Date.now() - 40 * 86_400_000),
          turn: 1,
          actionType: "campaign",
          actionCost: 1,
          result: { success: true, message: "Synthetic", detail: "x".repeat(100) },
        }))
      );
      vi.mocked(uploadVerifiedArchive).mockImplementationOnce(async () => {
        await eraseActionHistory(db, { characterId });
      });
      await expect(
        archiveOldActionLogs(db, { cutoff: 2800, now: Date.now(), dryRun: false })
      ).rejects.toThrow("Action log batch changed during archival");
      expect(await col.countDocuments({ characterId })).toBe(0);
      expect(await actionLogArchivesCollection(db).countDocuments({ characterId })).toBe(0);
    });

    it("retries cleanup of expired uploads without deleting a healthy archive", async () => {
      const col = actionArchiveReceiptsCollection(db);
      await col.deleteMany({});
      const expired = new ObjectId();
      const committed = new ObjectId();
      const healthy = new ObjectId();
      const now = new Date();
      const location = (_id: ObjectId) => ({
        endpoint: "https://example.invalid",
        bucket: "synthetic",
        key: "scoped/" + actionArchiveKey(db.databaseName, _id),
      });
      const ends = new Date(now.getTime() - 10_000);
      await col.insertMany([
        { _id: expired, expiresAt: ends, location: location(expired) },
        { _id: committed, expiresAt: ends, location: location(committed) },
        { _id: healthy, expiresAt: new Date(now.getTime() + 10_000), location: location(healthy) },
      ]);
      vi.mocked(hasRetentionCommitWitness).mockImplementation(async (key) =>
        key.includes(committed.toHexString())
      );
      vi.mocked(deleteRetentionArchiveObjects).mockRejectedValueOnce(new Error("synthetic outage"));
      await expect(cleanActionArchiveObjects(db, now)).rejects.toThrow("synthetic outage");
      expect(await col.findOne({ _id: expired })).toMatchObject({ deleting: true });
      expect(await cleanActionArchiveObjects(db, now)).toBe(1);
      expect(deleteRetentionArchiveObjects).toHaveBeenLastCalledWith([
        { key: actionArchiveKey(db.databaseName, expired), expected: location(expired) },
      ]);
      expect((await col.find({}).toArray()).map((row) => row._id)).toEqual([healthy]);
    });

    it.runIf(REAL_MONGO_ENABLED)("can read an offline standalone database", async () => {
      const offline = await startIsolatedMongod("ahd-test-action-offline-");
      try {
        const characterId = new ObjectId();
        await offline.db
          .collection("actionLogs")
          .insertOne({ characterId, actionType: "campaign" });
        expect(await countActionHistory(offline.db, { characterId })).toBe(1);
      } finally {
        await stopIsolatedMongod(offline);
      }
    });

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
