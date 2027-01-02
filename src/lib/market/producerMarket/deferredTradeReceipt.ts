import { ObjectId, type Db } from "mongodb";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { fundedInputThroughput } from "./fundedSectorRules";
import type { ProducerTradeReceipt } from "./producerQuotes";
import { encodeReceiptAsync, stageReceiptChunks } from "./receiptStorage";
import type { ProducerSectorTarget } from "./settlement";

export interface TradeReceiptArchive {
  version: 1;
  worldEpoch: string;
  turn: number;
  createdAt: string;
  targets: readonly ProducerSectorTarget[];
  tradeReceipt: ProducerTradeReceipt;
}

/**
 * Strip heavy per-fill, per-offer, and per-order arrays from the synchronous
 * crash-recovery receipt while preserving all cash, target, and sector state.
 */
export function buildSyncFrozenPayload<
  T extends {
    request: { externalOffers?: unknown; externalOrders?: unknown };
    result: { tradeReceipt: { turn: number; tradeCount: number } };
  },
>(payload: T): T {
  return {
    ...payload,
    request: {
      ...payload.request,
      externalOffers: [],
      externalOrders: [],
    },
    result: {
      ...payload.result,
      tradeReceipt: {
        turn: payload.result.tradeReceipt.turn,
        offers: [],
        orders: [],
        fills: [],
        tradeCount: payload.result.tradeReceipt.tradeCount,
      },
    },
  };
}

/**
 * Encode and store the full per-fill trade receipt on an already-settled turn
 * document outside the synchronous turn lock.
 */
export async function archiveDeferredTradeReceipt(
  db: Db,
  input: {
    key: string;
    worldEpoch: string;
    turn: number;
    createdAt: string;
    targets: readonly ProducerSectorTarget[];
    tradeReceipt: ProducerTradeReceipt;
  }
): Promise<void> {
  const archive: TradeReceiptArchive = {
    version: 1,
    worldEpoch: input.worldEpoch,
    turn: input.turn,
    createdAt: input.createdAt,
    targets: input.targets,
    tradeReceipt: input.tradeReceipt,
  };
  const encoded = await encodeReceiptAsync(archive, undefined, {
    trustedPlain: true,
    stageBatchSize: 64,
    onCompressedBatch: async (chunks) => {
      await stageReceiptChunks(db, chunks);
    },
  });
  await producerEconomyTurnsCollection<{
    _id: string;
    status: string;
    tradeReceiptPayload?: string;
    tradeReceiptDigest?: string;
  }>(db).updateOne(
    { _id: input.key, status: "settled" },
    {
      $set: {
        tradeReceiptPayload: encoded.payload,
        tradeReceiptDigest: encoded.digest,
      },
    }
  );
}

export async function publishIdleProducerSectors(
  db: Db,
  worldEpoch: string,
  turn: number,
  { ids, openingTurn }: { ids: readonly string[]; openingTurn: number },
  maxLanes = 12
) {
  const sectors = corporateSectorsCollection(db);
  const unique = [...new Set(ids)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += 1_000) batches.push(unique.slice(i, i + 1_000));
  await runInLanes(batches, Math.max(1, maxLanes), async (batch) => {
    await sectors.updateMany(
      {
        _id: { $in: batch.map((id) => new ObjectId(id)) },
        "producerCapacity.worldEpoch": worldEpoch,
        "producerCapacity.turn": { $gte: openingTurn, $lt: turn },
      },
      {
        $set: {
          producerCapacity: { worldEpoch, turn },
          "producerInventory.worldEpoch": worldEpoch,
          "producerInventory.turn": turn,
          ...fundedInputThroughput(null),
        },
      }
    );
  });
}

export function maybeDeferTradeReceiptArchival(
  db: Db,
  input: {
    worldEpoch: string;
    deferTradeReceiptArchival?: boolean;
    defer?: (label: string, run: () => Promise<void>) => void;
  },
  key: string,
  turn: number,
  claimedPayload:
    | {
        createdAt: string;
        targets: readonly ProducerSectorTarget[];
        result: { tradeReceipt: ProducerTradeReceipt };
      }
    | undefined
): void {
  if (!input.deferTradeReceiptArchival || !input.defer || !claimedPayload) return;
  const { createdAt, targets, result } = claimedPayload;
  input.defer("producerReceipt.archiveTradeReceipt", () =>
    archiveDeferredTradeReceipt(db, {
      key,
      worldEpoch: input.worldEpoch,
      turn,
      createdAt,
      targets,
      tradeReceipt: result.tradeReceipt,
    })
  );
}
