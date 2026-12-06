import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { withSessionDb } from "@/lib/db/sessionDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
/**
 * Bucket Approval Decay
 *
 * Decays every character and NPP per-bucket approval modifier ("dim:bucket"
 * keys) by 0.5% per turn toward 0, so approval effects fade over time and need
 * ongoing action to maintain. About 21% decay per game year (48 turns).
 */

import { decayApprovals } from "@/lib/legislature/rules/approvalDecay";
import { getDb } from "@/lib/mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { NPP } from "@/lib/db/types";

/**
 * Process bucket approval decay for all characters and NPPs.
 * Called once per turn during turn processing.
 *
 * @returns Summary of characters and NPPs processed
 */
export async function processBucketApprovalDecay(
  currentTurn?: number,
  elapsedTurns = 1,
  expectedWorldId?: string
): Promise<{
  charactersProcessed: number;
  nppsProcessed: number;
}> {
  const db = await getDb();

  const [characters, npps] = await loadBucketApprovals(db);
  if (![characters, npps].some((rows) => rows.some((row) => decayApprovals(row.bucketApprovals))))
    return { charactersProcessed: 0, nppsProcessed: 0 };

  const turn =
    currentTurn ??
    (await gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }))
      ?.currentTurn ??
    0;
  const settle = (settlementDb: Db) =>
    withTurnValueSettlement(settlementDb, "bucket-approval-decay", turn, (txDb) =>
      decayBuckets(txDb, elapsedTurns)
    );
  if (expectedWorldId === undefined) return settle(db);
  return withSessionDb(db, async (txDb) => {
    const world = await gameStateCollection(txDb).findOne(
      { _id: "current", worldEpochId: expectedWorldId },
      { projection: { _id: 1 } }
    );
    if (!world) throw new Error("World changed before bucket approval decay");
    return settle(txDb);
  });
}

const filter = { bucketApprovals: { $exists: true, $ne: {} } };
const options = { projection: { _id: 1, bucketApprovals: 1 } };

function loadBucketApprovals(db: Db) {
  return Promise.all([
    charactersCollection(db).find(filter, options).toArray(),
    nppsCollection(db)
      .find({ ...filter, retiredAt: null }, options)
      .toArray(),
  ]);
}

function decayOperations<T extends { _id: ObjectId; bucketApprovals?: Record<string, number> }>(
  rows: readonly T[],
  elapsedTurns: number
) {
  return rows.flatMap((row) => {
    let decayed = decayApprovals(row.bucketApprovals);
    for (let elapsed = 1; elapsed < elapsedTurns && decayed; elapsed++)
      decayed = decayApprovals(decayed) ?? decayed;
    if (!decayed) return [];
    return [
      {
        updateOne: {
          // Compare the snapshot so an API credit arriving during decay is never lost.
          filter: { _id: row._id, bucketApprovals: row.bucketApprovals! },
          update: { $set: { bucketApprovals: decayed } },
        },
      },
    ];
  });
}

const NPP_DECAY_BULK_CHUNK = 500;

async function writeNppDecay(
  collection: ReturnType<typeof nppsCollection<NPP>>,
  ops: readonly AnyBulkWriteOperation<NPP>[],
  offset = 0
): Promise<number> {
  if (offset >= ops.length) return 0;
  // A transaction must finish each command before sending the next one.
  const result = await collection.bulkWrite(ops.slice(offset, offset + NPP_DECAY_BULK_CHUNK), {
    ordered: false,
  });
  return (
    result.modifiedCount + (await writeNppDecay(collection, ops, offset + NPP_DECAY_BULK_CHUNK))
  );
}

async function decayBuckets(
  db: Db,
  elapsedTurns: number
): Promise<{ charactersProcessed: number; nppsProcessed: number }> {
  // MongoDB sessions require serial operations inside a transaction.
  const characters = charactersCollection(db);
  const npps = nppsCollection(db);
  const charOps = decayOperations(await characters.find(filter, options).toArray(), elapsedTurns);
  const nppOps = decayOperations(
    await npps.find({ ...filter, retiredAt: null }, options).toArray(),
    elapsedTurns
  );
  const charactersProcessed = charOps.length
    ? (await characters.bulkWrite(charOps, { ordered: false })).modifiedCount
    : 0;
  const nppsProcessed = await writeNppDecay(npps, nppOps);
  return { charactersProcessed, nppsProcessed };
}
