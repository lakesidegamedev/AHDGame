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
  expect(result.results[0].error).toMatch(/upload interrupted/);
  expect(f.memory.collection("financialTxLog").docs).toHaveLength(1);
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
  expect(onArchivedBatch).toHaveBeenCalledWith([expect.anything(), expect.anything()]);
  expect(uploadVerifiedArchive).toHaveBeenCalledTimes(1);
});
