/**
 * Bounded two-phase pruning of settled producer-economy turn receipts.
 *
 * Phase 1 unsets `payload` on settled turns older than the retention window
 * while preserving turn metadata. Phase 2 runs once no expired envelopes remain,
 * collecting referenced chunk IDs from retained turns and deleting orphan chunks
 * in bounded batches.
 */
import type { Binary, Db, Filter } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { producerEconomyTurnChunksCollection } from "@/lib/db/repositories/producerEconomyTurnChunks";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import { decodeReceiptPayload } from "@/lib/market/producerMarket/receiptChunks";
import { pendingDeferredTurnWork } from "@/lib/turn/deferredTurnWork";

/** Keep 72 turns (3 days at hourly cadence) of full chunked receipts live. */
export const PRODUCER_RECEIPT_RETENTION_TURNS = 72;

const DEFAULT_TURN_BATCH = 20;
const DEFAULT_CHUNK_BATCH = 500;
const RECEIPT_ROOT_DECODE_LIMIT = 16 * 1024 * 1024;

type GameStateLock = { _id: string; currentTurn?: number; isProcessing?: boolean };
type ProducerTurnRow = {
  _id: string;
  turn?: number;
  status?: string;
  payload?: Binary | string;
  tradeReceiptPayload?: Binary | string;
  receiptPrunedAt?: Date;
};
type ChunkIdRow = { _id: string };

export interface ProducerReceiptPruneOptions {
  retentionTurns?: number;
  turnBatch?: number;
  chunkBatch?: number;
}

export interface ProducerReceiptPruneResult {
  skipped?: "no-game-state" | "turn-processing";
  cutoff: number;
  prunedTurns: number;
  deletedChunks: number;
}

function collectFallbackChunkIds(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectFallbackChunkIds(item, out);
    return;
  }
  if (!value || typeof value !== "object") return;
  if ("$producerReceiptArray" in value) {
    const ids = (value as { $producerReceiptArray?: unknown }).$producerReceiptArray;
    if (Array.isArray(ids)) {
      for (const id of ids) {
        if (typeof id === "string" && id.length > 0) out.add(id);
      }
    }
    return;
  }
  for (const child of Object.values(value)) collectFallbackChunkIds(child, out);
}

/**
 * Extract every content-addressed chunk ID referenced by a compressed
 * `producerEconomyTurns` payload.
 */
export function extractReceiptChunkIds(payload: Binary | string): string[] {
  const bytes = decodeReceiptPayload(payload, RECEIPT_ROOT_DECODE_LIMIT);
  const envelope: unknown = JSON.parse(bytes.toString("utf8"));
  const ids = new Set<string>();
  if (
    envelope != null &&
    typeof envelope === "object" &&
    "$producerReceiptVersion" in envelope &&
    (envelope as { $producerReceiptVersion?: unknown }).$producerReceiptVersion === 2 &&
    "chunks" in envelope &&
    Array.isArray((envelope as { chunks?: unknown }).chunks)
  ) {
    for (const id of (envelope as { chunks: unknown[] }).chunks) {
      if (typeof id === "string" && id.length > 0) ids.add(id);
    }
    return [...ids];
  }
  collectFallbackChunkIds(envelope, ids);
  return [...ids];
}

/**
 * Retire expired `producerEconomyTurns` payloads and sweep unreferenced chunks
 * from `producerEconomyTurnChunks` in bounded batches between turns.
 */
export async function pruneProducerReceipts(
  db: Db,
  opts: ProducerReceiptPruneOptions = {}
): Promise<ProducerReceiptPruneResult> {
  const retentionTurns = opts.retentionTurns ?? PRODUCER_RECEIPT_RETENTION_TURNS;
  const turnBatch = opts.turnBatch ?? DEFAULT_TURN_BATCH;
  const chunkBatch = opts.chunkBatch ?? DEFAULT_CHUNK_BATCH;

  const state = await gameStateCollection<GameStateLock>(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, isProcessing: 1 } }
  );
  const currentTurn = state?.currentTurn;
  if (typeof currentTurn !== "number" || !Number.isFinite(currentTurn)) {
    return { skipped: "no-game-state", cutoff: 0, prunedTurns: 0, deletedChunks: 0 };
  }

  const cutoff = currentTurn - retentionTurns;
  // A receipt archived after the turn stages its chunks before any turn row
  // points at them, so they look orphaned until that job finishes.
  if (state?.isProcessing || pendingDeferredTurnWork() > 0) {
    return { skipped: "turn-processing", cutoff, prunedTurns: 0, deletedChunks: 0 };
  }
  if (cutoff <= 0) {
    return { cutoff, prunedTurns: 0, deletedChunks: 0 };
  }

  const turnsCol = producerEconomyTurnsCollection<ProducerTurnRow>(db);
  const chunksCol = producerEconomyTurnChunksCollection<ChunkIdRow>(db);

  // Never prune the most recent settled turn even if turns stalled longer than
  // the retention window.
  const latestSettled = await turnsCol
    .find({ status: "settled" }, { projection: { _id: 1 } })
    .sort({ turn: -1 })
    .limit(1)
    .toArray();
  const protectedId = latestSettled[0]?._id;

  const expiredFilter: Filter<ProducerTurnRow> = {
    turn: { $lt: cutoff },
    $or: [{ payload: { $exists: true } }, { tradeReceiptPayload: { $exists: true } }],
    ...(protectedId !== undefined ? { _id: { $ne: protectedId } } : {}),
  };

  const expiredRows = await turnsCol
    .find(expiredFilter, { projection: { _id: 1 } })
    .sort({ turn: 1 })
    .limit(turnBatch)
    .toArray();

  let prunedTurns = 0;
  if (expiredRows.length > 0) {
    const res = await turnsCol.updateMany(
      { ...expiredFilter, _id: { $in: expiredRows.map((row) => row._id) } },
      { $unset: { payload: "", tradeReceiptPayload: "" }, $set: { receiptPrunedAt: new Date() } }
    );
    prunedTurns = res.modifiedCount ?? 0;
  }

  // Sweep orphan chunks only once all expired turn envelopes are retired so
  // the live chunk set can be computed from the small retained turn window.
  const remainingExpired = await turnsCol.countDocuments(expiredFilter);
  if (remainingExpired > 0) {
    return { cutoff, prunedTurns, deletedChunks: 0 };
  }

  const liveChunkIds = new Set<string>();
  const retainedCursor = turnsCol.find(
    { $or: [{ payload: { $exists: true } }, { tradeReceiptPayload: { $exists: true } }] },
    { projection: { _id: 1, payload: 1, tradeReceiptPayload: 1 } }
  );
  for await (const row of retainedCursor) {
    if (row.payload !== undefined && row.payload !== null) {
      for (const id of extractReceiptChunkIds(row.payload)) liveChunkIds.add(id);
    }
    if (row.tradeReceiptPayload !== undefined && row.tradeReceiptPayload !== null) {
      for (const id of extractReceiptChunkIds(row.tradeReceiptPayload)) liveChunkIds.add(id);
    }
  }

  const orphanIds: string[] = [];
  // The primary key covers this sweep without loading compressed chunk payloads.
  const chunkCursor = chunksCol
    .find({}, { projection: { _id: 1 }, hint: { _id: 1 } })
    .batchSize(500);
  for await (const chunk of chunkCursor) {
    const id = String(chunk._id);
    if (!liveChunkIds.has(id)) {
      orphanIds.push(id);
      if (orphanIds.length >= chunkBatch) break;
    }
  }

  if (orphanIds.length === 0) {
    return { cutoff, prunedTurns, deletedChunks: 0 };
  }

  // Re-check turn state right before deleting chunks so an in-flight turn
  // staging new chunks cannot race with the sweep.
  const latestState = await gameStateCollection<GameStateLock>(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, isProcessing: 1 } }
  );
  if (
    latestState?.isProcessing ||
    latestState?.currentTurn !== currentTurn ||
    pendingDeferredTurnWork() > 0
  ) {
    return { skipped: "turn-processing", cutoff, prunedTurns, deletedChunks: 0 };
  }

  const deleted = await chunksCol.deleteMany({ _id: { $in: orphanIds } });
  return { cutoff, prunedTurns, deletedChunks: deleted.deletedCount ?? 0 };
}
