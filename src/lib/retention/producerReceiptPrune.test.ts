import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { encodeReceipt } from "@/lib/market/producerMarket/receiptStorage";
import { deferAfterTurn, drainDeferredTurnWork } from "@/lib/turn/deferredTurnWork";
import {
  PRODUCER_RECEIPT_RETENTION_TURNS,
  extractReceiptChunkIds,
  pruneProducerReceipts,
} from "./producerReceiptPrune";

const CURRENT_TURN = PRODUCER_RECEIPT_RETENTION_TURNS + 100;
const OLD_TURN = CURRENT_TURN - PRODUCER_RECEIPT_RETENTION_TURNS - 1;
const EDGE_TURN = CURRENT_TURN - PRODUCER_RECEIPT_RETENTION_TURNS;

let db: Db;

beforeEach(async () => {
  // Test files share one process, so another file's queued work would look pending here.
  await drainDeferredTurnWork();
  db = createInMemoryDb() as unknown as Db;
  await db
    .collection<{ _id: string }>("gameState")
    .insertOne({ _id: "current", currentTurn: CURRENT_TURN, isProcessing: false } as never);
});

describe("pruneProducerReceipts", () => {
  it("skips when a turn is processing or cutoff is not positive", async () => {
    await db
      .collection<{ _id: string }>("gameState")
      .updateOne({ _id: "current" }, { $set: { isProcessing: true } });

    expect(await pruneProducerReceipts(db)).toEqual({
      skipped: "turn-processing",
      cutoff: EDGE_TURN,
      prunedTurns: 0,
      deletedChunks: 0,
    });

    await db
      .collection<{ _id: string }>("gameState")
      .updateOne({ _id: "current" }, { $set: { isProcessing: false, currentTurn: 10 } });

    expect(await pruneProducerReceipts(db)).toEqual({
      cutoff: 10 - PRODUCER_RECEIPT_RETENTION_TURNS,
      prunedTurns: 0,
      deletedChunks: 0,
    });
  });

  it("waits for an archive that is still staging chunks after the turn", async () => {
    deferAfterTurn("producerReceipt.archiveTradeReceipt", async () => {});
    expect(await pruneProducerReceipts(db)).toMatchObject({
      skipped: "turn-processing",
      deletedChunks: 0,
    });
    await drainDeferredTurnWork();
    expect(await pruneProducerReceipts(db)).not.toHaveProperty("skipped");
  });

  it("retires expired turn payloads while preserving metadata, recent turns, and shared chunks", async () => {
    const sharedRows = Array.from({ length: 120 }, (_, i) => ({ id: i, shared: true }));
    const oldOnlyRows = Array.from({ length: 120 }, (_, i) => ({ id: i, oldOnly: true }));
    const oldReceipt = encodeReceipt({ shared: sharedRows, oldOnly: oldOnlyRows });
    const recentReceipt = encodeReceipt({ shared: sharedRows });

    const allChunks = new Map(
      [...oldReceipt.chunks, ...recentReceipt.chunks].map((c) => [c._id, c])
    );
    await db.collection("producerEconomyTurnChunks").insertMany([...allChunks.values()] as never);

    await db.collection("producerEconomyTurns").insertMany([
      {
        _id: `["w",${OLD_TURN}]`,
        worldEpoch: "w",
        turn: OLD_TURN,
        status: "settled",
        digest: oldReceipt.digest,
        payload: oldReceipt.payload,
      },
      {
        _id: `["w",${EDGE_TURN}]`,
        worldEpoch: "w",
        turn: EDGE_TURN,
        status: "settled",
        digest: recentReceipt.digest,
        payload: recentReceipt.payload,
      },
    ] as never);

    const result = await pruneProducerReceipts(db);

    expect(result).toEqual({
      cutoff: EDGE_TURN,
      prunedTurns: 1,
      deletedChunks: oldReceipt.chunks.length - recentReceipt.chunks.length,
    });

    const oldDoc = await db
      .collection("producerEconomyTurns")
      .findOne({ _id: `["w",${OLD_TURN}]` as never });
    expect(oldDoc).toMatchObject({
      turn: OLD_TURN,
      status: "settled",
      digest: oldReceipt.digest,
    });
    expect(oldDoc?.payload).toBeUndefined();
    expect(oldDoc?.receiptPrunedAt).toBeInstanceOf(Date);

    const remainingIds = (await db.collection("producerEconomyTurnChunks").find({}).toArray()).map(
      (d) => String(d._id)
    );
    expect(remainingIds.sort()).toEqual(extractReceiptChunkIds(recentReceipt.payload).sort());
  });

  it("never prunes the latest settled turn even if it is older than the retention window", async () => {
    const receipt = encodeReceipt({ rows: Array.from({ length: 120 }, (_, i) => ({ id: i })) });
    await db.collection("producerEconomyTurnChunks").insertMany(receipt.chunks as never);
    await db.collection("producerEconomyTurns").insertOne({
      _id: `["w",${OLD_TURN}]`,
      worldEpoch: "w",
      turn: OLD_TURN,
      status: "settled",
      digest: receipt.digest,
      payload: receipt.payload,
    } as never);

    const result = await pruneProducerReceipts(db);
    expect(result).toEqual({ cutoff: EDGE_TURN, prunedTurns: 0, deletedChunks: 0 });
    expect(await db.collection("producerEconomyTurnChunks").countDocuments()).toBe(
      receipt.chunks.length
    );
  });

  it("aborts chunk deletion if a turn starts before the sweep deletes", async () => {
    await db.collection("producerEconomyTurnChunks").insertOne({
      _id: "orphan-chunk",
      payload: "dummy",
    } as never);

    // Flip isProcessing to true when the second gameState read runs inside delete guard.
    const origCollection = db.collection.bind(db);
    let gameStateReads = 0;
    const wrappedDb = new Proxy(db, {
      get(target, prop) {
        if (prop === "collection") {
          return (name: string) => {
            const col = origCollection(name);
            if (name !== "gameState") return col;
            return new Proxy(col, {
              get(cTarget, cProp) {
                if (cProp === "findOne") {
                  return async (...args: unknown[]) => {
                    gameStateReads += 1;
                    if (gameStateReads === 2) {
                      return { _id: "current", currentTurn: CURRENT_TURN, isProcessing: true };
                    }
                    return (col.findOne as (...a: unknown[]) => Promise<unknown>)(...args);
                  };
                }
                return Reflect.get(cTarget, cProp);
              },
            });
          };
        }
        return Reflect.get(target, prop);
      },
    });

    const result = await pruneProducerReceipts(wrappedDb);
    expect(result).toEqual({
      skipped: "turn-processing",
      cutoff: EDGE_TURN,
      prunedTurns: 0,
      deletedChunks: 0,
    });
    expect(await db.collection("producerEconomyTurnChunks").countDocuments()).toBe(1);
  });
});
