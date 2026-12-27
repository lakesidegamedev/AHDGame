import { createHash } from "node:crypto";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import {
  Binary,
  MongoBulkWriteError,
  MongoNetworkError,
  MongoWriteConcernError,
  type Db,
} from "mongodb";
import { producerEconomyTurnChunksCollection } from "@/lib/db/repositories/producerEconomyTurnChunks";
import { runInLanes } from "@/lib/turn/settlementLanes";

export const RECEIPT_CHUNK_DECODE_LIMIT = 8 * 1024 * 1024;
// Cap payloads below Mongo's BSON document limit with room for command overhead.
export const RECEIPT_WRITE_MAX_BATCH_BYTES = 12 * 1024 * 1024;
export const RECEIPT_WRITE_MAX_BATCH_CHUNKS = 64;
export interface ReceiptChunk {
  _id: string;
  payload: Binary | string;
}

// Only chunks hashed and encoded by this call path can use byte-for-byte
// read-back verification. Reconstructed or mutated chunks still need decoding.
const encodedChunks = new WeakMap<ReceiptChunk, { id: string; payload: Binary | string }>();
export const newReceiptChunk = (id: string, payload: Binary | string): ReceiptChunk => {
  const chunk = { _id: id, payload };
  encodedChunks.set(chunk, { id, payload: chunk.payload });
  return chunk;
};
const chunkBytes = (payload: Binary | string): Buffer => {
  if (typeof payload === "string") return Buffer.from(payload, "base64");
  if (payload instanceof Binary) {
    const raw = payload.buffer;
    return Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  // The in-memory DB copies BSON values as plain objects in tests.
  const copied = payload as { buffer?: Record<string, number> };
  if (copied.buffer && typeof copied.buffer === "object")
    return Buffer.from(Object.values(copied.buffer));
  throw new Error("Invalid producer receipt chunk payload");
};
export const decodeReceiptPayload = (payload: Binary | string, limit: number) => {
  const bytes = chunkBytes(payload);
  return bytes.length >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
    ? zstdDecompressSync(bytes, { maxOutputLength: limit })
    : gunzipSync(bytes, { maxOutputLength: limit });
};

function isDuplicateChunkError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("err" in error && error.err) return false;
  if ("writeErrors" in error && Array.isArray(error.writeErrors) && error.writeErrors.length)
    return error.writeErrors.every(
      (write: unknown) =>
        !!write && typeof write === "object" && "code" in write && write.code === 11000
    );
  return "code" in error && error.code === 11000;
}

export function createReceiptChunkFlusher(
  writeBatch: ((chunks: ReceiptChunk[]) => Promise<void>) | undefined,
  stageBatchCount: number,
  stageBatchBytes: number,
  stageLanes: number
) {
  const completed: ReceiptChunk[] = [];
  let completedHead = 0;
  let completedBytes = 0;
  const flushes = new Set<Promise<void>>();
  let writeFailure: { error: unknown } | undefined;
  const chunkSize = ({ payload }: ReceiptChunk) =>
    typeof payload === "string" ? Buffer.byteLength(payload) : payload.length();
  const takeFlushBatch = () => {
    const start = completedHead;
    let end = start;
    let bytes = 0;
    const limit = Math.min(completed.length, start + stageBatchCount);
    while (end < limit) {
      const size = chunkSize(completed[end]!);
      if (end > start && bytes + size > RECEIPT_WRITE_MAX_BATCH_BYTES) break;
      bytes += size;
      end++;
    }
    const batch = completed.slice(start, end);
    completedHead = end;
    if (completedHead >= completed.length) {
      completed.length = 0;
      completedHead = 0;
    } else if (completedHead >= 64 && completedHead * 2 >= completed.length) {
      completed.splice(0, completedHead);
      completedHead = 0;
    }
    completedBytes = Math.max(0, completedBytes - bytes);
    return batch;
  };
  const flush = async (minimumCount: number, minimumBytes = 0) => {
    if (!writeBatch) return;
    while (
      completed.length - completedHead > 0 &&
      (completed.length - completedHead >= minimumCount || completedBytes >= minimumBytes) &&
      !writeFailure
    ) {
      if (flushes.size >= stageLanes) {
        await Promise.race(flushes);
        continue;
      }
      const batch = takeFlushBatch();
      const job: Promise<void> = Promise.resolve()
        .then(() => writeBatch(batch))
        .catch((error: unknown) => {
          writeFailure ??= { error };
        })
        .finally(() => {
          flushes.delete(job);
        });
      flushes.add(job);
    }
  };
  const push = async (chunk: ReceiptChunk, size: number) => {
    if (!writeBatch || writeFailure) return;
    completed.push(chunk);
    completedBytes += size;
    if (completed.length - completedHead >= stageBatchCount || completedBytes >= stageBatchBytes)
      await flush(stageBatchCount, stageBatchBytes);
  };
  const drain = async () => {
    await flush(1, 1);
    await Promise.all(flushes);
  };
  return { push, drain, failure: () => writeFailure };
}

/** All chunks land before the caller atomically claims the complete manifest. */
export async function stageReceiptChunks(
  db: Db,
  chunks: readonly ReceiptChunk[],
  checkBudget?: () => void
): Promise<void> {
  if (!chunks.length) return;
  checkBudget?.();
  // Content hash is the primary key. Mongo's built-in unique _id index is sufficient.
  // Split large chunk sets into bounded parallel batches to overlap wire and server time.
  const collection = producerEconomyTurnChunksCollection<ReceiptChunk>(db);
  const inserted = new Set<string>();
  const ambiguous = new Set<string>();
  const uncertainWrites = new Map<string, unknown>();
  const explicitDuplicates = new Set<string>();
  const sizeOf = ({ payload }: ReceiptChunk) =>
    typeof payload === "string" ? Buffer.byteLength(payload) : payload.length();
  const CHUNK_WRITE_LANES = 12;
  let unique: ReceiptChunk[];
  if (chunks.length <= 1) {
    unique = chunks as ReceiptChunk[];
  } else {
    const seen = new Set<string>();
    unique = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (!seen.has(chunk._id)) {
        seen.add(chunk._id);
        unique.push(chunk);
      }
    }
  }
  let totalBytes = 0;
  for (let i = 0; i < unique.length; i++) totalBytes += sizeOf(unique[i]);
  const targetBatches = Math.max(
    1,
    Math.ceil(totalBytes / RECEIPT_WRITE_MAX_BATCH_BYTES),
    Math.ceil(unique.length / RECEIPT_WRITE_MAX_BATCH_CHUNKS)
  );
  const laneCount = Math.min(CHUNK_WRITE_LANES, targetBatches);
  const lanes = Array.from({ length: laneCount }, () => ({
    bytes: 0,
    batchBytes: 0,
    batches: [] as ReceiptChunk[][],
  }));
  for (const chunk of laneCount <= 1 ? [] : [...unique].sort((a, b) => sizeOf(b) - sizeOf(a))) {
    const lane = lanes.reduce((best, candidate) =>
      candidate.bytes < best.bytes ? candidate : best
    );
    const size = sizeOf(chunk);
    let batch = lane.batches.at(-1);
    if (
      !batch ||
      batch.length >= RECEIPT_WRITE_MAX_BATCH_CHUNKS ||
      lane.batchBytes + size > RECEIPT_WRITE_MAX_BATCH_BYTES
    ) {
      batch = [];
      lane.batches.push(batch);
      lane.batchBytes = 0;
    }
    batch.push(chunk);
    lane.bytes += size;
    lane.batchBytes += size;
  }
  const insertBatch = async (batch: ReceiptChunk[], retry = false) => {
    checkBudget?.();
    try {
      await collection.insertMany(batch, { ordered: false });
      for (const chunk of batch) inserted.add(chunk._id);
    } catch (error) {
      if (!isDuplicateChunkError(error)) {
        if (
          error instanceof MongoNetworkError ||
          error instanceof MongoWriteConcernError ||
          (error instanceof MongoBulkWriteError &&
            error.result.getWriteConcernError() &&
            (Array.isArray(error.writeErrors)
              ? error.writeErrors.length === 0
              : !error.writeErrors))
        ) {
          for (const chunk of batch) uncertainWrites.set(chunk._id, error);
          return;
        }
        throw error;
      }
      const duplicate = error as {
        writeErrors?: { index?: number }[];
      };
      if (
        duplicate.writeErrors?.length &&
        duplicate.writeErrors.every(
          ({ index }) =>
            index !== undefined && Number.isInteger(index) && index >= 0 && index < batch.length
        )
      ) {
        const failed = new Set(duplicate.writeErrors.map(({ index }) => index));
        batch.forEach((chunk, index) => {
          if (failed.has(index)) explicitDuplicates.add(chunk._id);
          else inserted.add(chunk._id);
        });
      } else if (!retry) {
        for (const chunk of batch) ambiguous.add(chunk._id);
      }
    }
  };
  const batches = laneCount <= 1 ? [unique] : lanes.flatMap(({ batches }) => batches);
  await runInLanes(batches, laneCount, (batch) => insertBatch(batch));
  const verify = unique.filter((chunk) => {
    const encoded = encodedChunks.get(chunk);
    return (
      !inserted.has(chunk._id) || encoded?.id !== chunk._id || encoded.payload !== chunk.payload
    );
  });
  if (!verify.length) return;
  const readBack = async (rows: ReceiptChunk[]) => {
    const expected = new Map(rows.map((chunk) => [chunk._id, encodedChunks.get(chunk)]));
    const stored = collection
      .find({ _id: { $in: [...expected.keys()] } })
      .batchSize(Math.max(64, rows.length));
    const found = new Set<string>();
    for await (const chunk of stored) {
      checkBudget?.();
      found.add(chunk._id);
      const encoded = expected.get(chunk._id);
      if (
        encoded?.id === chunk._id &&
        (encoded.payload === chunk.payload ||
          (encoded.payload instanceof Binary &&
            chunk.payload instanceof Binary &&
            Buffer.compare(encoded.payload.buffer, chunk.payload.buffer) === 0))
      )
        continue;
      if (
        createHash("sha256")
          .update(decodeReceiptPayload(chunk.payload, RECEIPT_CHUNK_DECODE_LIMIT))
          .digest("hex") !== chunk._id
      )
        throw new Error("Staged producer receipt chunk checksum mismatch");
    }
    return rows.filter((chunk) => !found.has(chunk._id));
  };
  const verifiedIds = verify.filter((chunk) => {
    const encoded = encodedChunks.get(chunk);
    return (
      explicitDuplicates.has(chunk._id) &&
      /^[a-f0-9]{64}$/.test(chunk._id) &&
      encoded?.id === chunk._id &&
      encoded.payload === chunk.payload
    );
  });
  const projected = new Set(verifiedIds.map((chunk) => chunk._id));
  if (projected.size) {
    const stored = collection
      .find({ _id: { $in: [...projected] } }, { projection: { _id: 1 } })
      .batchSize(Math.max(64, projected.size));
    const found = new Set<string>();
    for await (const { _id } of stored) {
      checkBudget?.();
      found.add(_id);
    }
    if (found.size !== projected.size) throw new Error("Missing staged producer receipt chunk");
  }
  const uncertain = verify.filter((chunk) => !projected.has(chunk._id));
  if (!uncertain.length) return;
  let missing = await readBack(uncertain);
  if (missing.length && missing.every((chunk) => ambiguous.has(chunk._id))) {
    // A duplicate without write details may have interrupted a partial insert.
    await insertBatch(missing, true);
    missing = missing.filter((chunk) => {
      const encoded = encodedChunks.get(chunk);
      return (
        !inserted.has(chunk._id) || encoded?.id !== chunk._id || encoded.payload !== chunk.payload
      );
    });
    if (missing.length) missing = await readBack(missing);
  }
  if (missing.length) {
    const failed = missing.find(({ _id }) => uncertainWrites.has(_id));
    if (failed) throw uncertainWrites.get(failed._id);
    throw new Error("Missing staged producer receipt chunk");
  }
}
