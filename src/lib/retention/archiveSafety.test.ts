import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { getDb } from "@/lib/mongodb";
import { uploadVerifiedArchive } from "@/lib/r2";
import { runRetention } from "./retention";
import { BOUNDED_RETENTION_ROWS_PER_PASS } from "./policy";
import { archiveDocs } from "./archive";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/r2", () => ({
  isR2ArchiveEnabled: () => true,
  uploadVerifiedArchive: vi.fn(async () => {}),
}));
vi.mock("./policy", async (importOriginal) => {
  const policy = await importOriginal<typeof import("./policy")>();
  return {
    ...policy,
    RETENTION_POLICIES: policy.RETENTION_POLICIES.map((entry) =>
      entry.collection === "partyPoliticalStrengthLedger" ? { ...entry, batchLimit: 2 } : entry
    ),
  };
});

function fixture() {
  const f = createTransactionalMemoryDb();
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 100000 }]);
  f.memory.seed("financialTxLog", [
    { _id: new ObjectId(), turn: 1, amount: 100, currencyCode: "USD" },
  ]);
  Object.assign(f.db, { databaseName: "synthetic" });
  vi.mocked(getDb).mockResolvedValue(f.db);
  return f;
}

async function setCutoff(f: ReturnType<typeof fixture>, cutoff: number) {
  await f.memory.collection("gameState").updateOne({}, { $set: { currentTurn: cutoff + 72 } });
}

beforeEach(() => vi.clearAllMocks());
it("never deletes a late historical receipt outside the verified upload", async () => {
  const f = fixture(),
    late = new ObjectId();
  vi.mocked(uploadVerifiedArchive).mockImplementationOnce(async () => {
    await f.memory
      .collection("financialTxLog")
      .insertOne({ _id: late, turn: 1, amount: 200, currencyCode: "USD" });
  });
  const result = await runRetention({ dryRun: false, collections: ["financialTxLog"] });
  expect(result.results[0]).toMatchObject({ archivedCount: 1, deletedCount: 1 });
  expect(f.memory.collection("financialTxLog").docs.map((row) => String(row._id))).toEqual([
    late.toString(),
  ]);
});
it("retains an archived identity whose contents changed while the upload was in flight", async () => {
  const f = fixture();
  vi.mocked(uploadVerifiedArchive).mockImplementationOnce(async () => {
    await f.memory.collection("financialTxLog").updateOne({}, { $set: { amount: 250 } });
  });
  const result = await runRetention({ dryRun: false, collections: ["financialTxLog"] });
  expect(result.results[0]).toMatchObject({ archivedCount: 1, deletedCount: 0 });
  expect(f.memory.collection("financialTxLog").docs[0].amount).toBe(250);
});
it("reports deferred archive comparisons and still deletes healthy sibling rows", async () => {
  const f = fixture();
  const wideId = new ObjectId();
  await f.memory.collection("financialTxLog").insertOne({
    _id: wideId,
    turn: 1,
    values: Array.from({ length: 10_000 }, () => 1),
  });
  const result = await runRetention({ dryRun: false, collections: ["financialTxLog"] });
  expect(result.results[0]).toMatchObject({
    archivedCount: 2,
    deletedCount: 1,
    error: "Archive comparison deferred for 1 snapshot(s)",
  });
  expect(f.memory.collection("financialTxLog").docs.map((row) => row._id)).toEqual([wideId]);
});

it("leaves all source receipts online when archive publication fails", async () => {
  const f = fixture();
  vi.mocked(uploadVerifiedArchive).mockRejectedValueOnce(new Error("upload interrupted"));
  const result = await runRetention({ dryRun: false, collections: ["financialTxLog"] });
  expect(result.results[0].error).toBe("upload interrupted");
  expect(f.memory.collection("financialTxLog").docs).toHaveLength(1);
});

it("keeps the existing downsample cohort as consecutive cutoffs age new turns", async () => {
  const f = fixture();
  const collection = "orgRegLedger";
  const col = f.memory.collection(collection);
  const legacy = [6, 12, 18, 24, 30, 31];
  f.memory.seed(
    collection,
    [...legacy, 36, 37, 38].map((turn) => ({ _id: new ObjectId(), turn }))
  );
  for (const cutoff of [36, 37, 38]) {
    await setCutoff(f, cutoff);
    const result = await runRetention({ dryRun: false, collections: [collection] });
    expect(result.results[0].error).toBeUndefined();
    expect(result.results[0].protectedBeforeTurn).toBe(36);
    expect(col.docs.map((row) => row.turn)).toEqual(
      cutoff < 38 ? [...legacy, 36, 37, 38] : [...legacy, 36, 38]
    );
  }
  expect(col.docs.find((row) => row.turn === 36)?.retentionArchiveKey).toContain("sha256-");
  expect(uploadVerifiedArchive).toHaveBeenCalledTimes(2);
});

it("keeps each pass bounded even when the first batch contains only retained points", async () => {
  const f = fixture();
  const collection = "partyPoliticalStrengthLedger";
  const opts = { collections: [collection], dryRun: false };
  const col = f.memory.collection(collection);
  await setCutoff(f, 36);
  await runRetention(opts);
  f.memory.seed(
    collection,
    [6, 36, 36, 37, 38, 42, 49, 50].map((turn) => ({ _id: new ObjectId(), turn }))
  );
  await setCutoff(f, 50);

  const preview = await runRetention({ ...opts, dryRun: true });
  expect(preview.results[0]).toMatchObject({
    batchLimit: 2,
    matchCount: 2,
    wouldKeep: 2,
    wouldDelete: 0,
  });
  expect(uploadVerifiedArchive).not.toHaveBeenCalled();

  for (const deletedCount of [0, 2, 1]) {
    const { results } = await runRetention(opts);
    expect(results[0]).toMatchObject({ matchCount: 2, archivedCount: 2, deletedCount });
    expect(results[0].error).toBeUndefined();
  }
  const retry = await runRetention(opts);
  expect(retry.results[0]).toMatchObject({ matchCount: 0, archivedCount: 0, deletedCount: 0 });
  expect(col.docs.map((row) => row.turn)).toEqual([6, 36, 36, 42, 50]);
  expect(uploadVerifiedArchive).toHaveBeenCalledTimes(3);
});

it("replays a verified downsample part by content after deletion is interrupted", async () => {
  const f = fixture();
  const collection = "indexFundSnapshots";
  const opts = { collections: [collection], dryRun: false };
  const col = f.memory.collection(collection);
  await setCutoff(f, 36);
  await runRetention(opts);
  f.memory.seed(collection, [{ _id: new ObjectId(), turn: 37 }]);
  await setCutoff(f, 38);
  vi.spyOn(col, "deleteMany").mockRejectedValueOnce(new Error("delete interrupted"));

  const failed = await runRetention(opts);
  expect(failed.results[0]).toMatchObject({
    archivedCount: 1,
    deletedCount: 0,
    error: "delete interrupted",
  });
  expect(col.docs).toHaveLength(1);
  await setCutoff(f, 39);
  const retry = await runRetention(opts);
  expect(retry.results[0]).toMatchObject({
    archivedCount: 1,
    deletedCount: 1,
    archiveKeys: failed.results[0].archiveKeys,
  });
  expect(retry.results[0].error).toBeUndefined();
  expect(col.docs).toHaveLength(0);
  const [first, second] = vi.mocked(uploadVerifiedArchive).mock.calls;
  expect(second).toEqual(first);
});

it("keeps downsample candidates unmodified until the archive verifies", async () => {
  const f = fixture();
  const collection = "orgRegLedger";
  const opts = { collections: [collection], dryRun: false };
  await setCutoff(f, 36);
  await runRetention(opts);
  const rows = [36, 37].map((turn) => ({ _id: new ObjectId(), turn }));
  const col = f.memory.seed(collection, rows);
  await setCutoff(f, 38);
  vi.mocked(uploadVerifiedArchive).mockRejectedValueOnce(
    new Error("Archive verification interrupted")
  );

  const failed = await runRetention(opts);
  expect(failed.results[0]).toMatchObject({
    archivedCount: 0,
    deletedCount: 0,
    error: "Archive verification interrupted",
  });
  expect(col.docs).toEqual(rows);

  const retry = await runRetention(opts);
  expect(retry.results[0]).toMatchObject({ archivedCount: 2, deletedCount: 1 });
  expect(retry.results[0].error).toBeUndefined();
  expect(col.docs).toEqual([
    { ...rows[0], retentionArchiveKey: retry.results[0].archiveKeys?.[0] },
  ]);
});

it("keeps an archived row online if the world changes before the downsample is applied", async () => {
  const f = fixture();
  const collection = "orgRegLedger";
  const opts = { collections: [collection], dryRun: false };
  await setCutoff(f, 36);
  await runRetention(opts);
  const col = f.memory.seed(collection, [{ _id: new ObjectId(), turn: 37 }]);
  await setCutoff(f, 38);
  vi.mocked(uploadVerifiedArchive).mockImplementationOnce(async () => {
    await f.memory.collection("gameState").updateOne({}, { $set: { worldEpochId: "new-world" } });
  });

  const interrupted = await runRetention(opts);
  expect(interrupted.results[0]).toMatchObject({
    archivedCount: 1,
    deletedCount: 0,
    error: "World changed during downsample archival",
  });
  expect(col.docs).toHaveLength(1);
  const nextWorld = await runRetention(opts);
  expect(nextWorld.results[0]).toMatchObject({ protectedBeforeTurn: 38, matchCount: 0 });
  expect(nextWorld.results[0].error).toBeUndefined();
});

it("removes old claims in capped commands and is a no-op on a second pass", async () => {
  const f = fixture();
  const id = (n: number) => "posthog-event:" + n.toString(16).padStart(64, "0");
  const protectedRows = [
    { _id: "player-wealth", value: 10 },
    { _id: "character-activation:live:42", value: 10 },
    { _id: id(102), value: 100000 - 2160 },
    { _id: id(103), value: 0 },
  ];
  f.memory.seed("analyticsRecords", [
    ...Array.from({ length: 101 }, (_, index) => ({ _id: id(index), value: 1 })),
    ...protectedRows,
  ]);
  const col = f.memory.collection("analyticsRecords");
  const remove = vi.spyOn(col, "deleteMany");
  const count = vi.spyOn(col, "countDocuments");
  const options = { dryRun: false, collections: ["analyticsRecords"], compact: true };
  const result = await runRetention(options);
  expect(result.results[0]).toMatchObject({
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    cutoff: 97840,
    archivedCount: 101,
    deletedCount: 101,
  });
  expect(result.results[0].compacted).toBeUndefined();
  expect(count).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ limit: BOUNDED_RETENTION_ROWS_PER_PASS })
  );
  expect(
    remove.mock.calls.map(([filter]) => {
      const andClauses = (filter as { $and?: Array<{ $or?: unknown[] }> }).$and;
      return andClauses?.at(-1)?.$or?.length;
    })
  ).toEqual([100, 1]);
  expect(col.docs).toEqual(protectedRows);
  const retry = await runRetention(options);
  expect(retry.results[0]).toMatchObject({ matchCount: 0, wouldDelete: 0 });
  expect(remove).toHaveBeenCalledTimes(2);
  expect(uploadVerifiedArchive).toHaveBeenCalledTimes(1);
});

it("limits selected rows before archiving", async () => {
  const f = fixture();
  f.memory.seed("financialTxLog", [
    { _id: new ObjectId(), turn: 1 },
    { _id: new ObjectId(), turn: 2 },
    { _id: new ObjectId(), turn: 3 },
  ]);
  const onArchivedBatch = vi.fn(async () => {});
  const result = await archiveDocs({
    db: f.db,
    dbName: "synthetic",
    collection: "financialTxLog",
    filter: { turn: { $lt: 4 } },
    cutoff: 4,
    stamp: "fixture",
    maxRows: 2,
    onArchivedBatch,
  });
  expect(result.archivedCount).toBe(2);
  expect(onArchivedBatch).toHaveBeenCalledWith(
    [expect.anything(), expect.anything()],
    result.keys[0]
  );
  expect(uploadVerifiedArchive).toHaveBeenCalledTimes(1);
});
