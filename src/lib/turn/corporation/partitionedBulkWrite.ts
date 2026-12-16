/**
 * Split one large bulkWrite into a few concurrent ordered bulkWrites touching
 * disjoint documents. Operations are partitioned by scalar _id with document-
 * local guards preserved in original relative order per partition, so the final
 * state matches a single ordered bulkWrite. Inserts, non-scalar _id filters,
 * and _id operator queries fall back to the single ordered bulkWrite.
 * Difference: on failure other partitions still run; callers abort the turn.
 */

import { runInLanes } from "@/lib/turn/settlementLanes";
import { ObjectId, type AnyBulkWriteOperation, type Collection, type Document } from "mongodb";

/** Below this many ops one round of batches is already cheap. */
const MIN_OPS_TO_PARTITION = 2000;
const DEFAULT_PARTITIONS = 4;

export function bulkOperationId(op: object): string | null {
  const body =
    "updateOne" in op
      ? op.updateOne
      : "replaceOne" in op
        ? op.replaceOne
        : "deleteOne" in op
          ? op.deleteOne
          : null;
  if (!body) return null;
  if (typeof body !== "object" || body === null || !("filter" in body)) return null;
  const filter = body.filter as Record<string, unknown> | undefined;
  if (!filter) return null;
  // Extra predicates can reject this document but cannot select another id.
  // Keep guarded writes with the same document's earlier economic writes.
  const id = filter._id;
  if (id instanceof ObjectId) return `o:${id.toHexString()}`;
  if (typeof id === "string") return `s:${id}`;
  return null;
}

/**
 * Group ops into at most `partitions` lists such that all ops on one document
 * share a list and keep their original order. Returns null when an op cannot
 * be keyed by `_id`, meaning the caller must not split the write.
 */
export function partitionBulkOpsById<T extends Document>(
  ops: readonly AnyBulkWriteOperation<T>[],
  partitions: number
): AnyBulkWriteOperation<T>[][] | null {
  const ranks = new Uint32Array(ops.length);
  let position = 0;
  const firstSeen = new Map<string, number>();
  for (const op of ops) {
    const key = bulkOperationId(op);
    if (key === null) return null;
    let rank = firstSeen.get(key);
    if (rank === undefined) {
      rank = firstSeen.size;
      firstSeen.set(key, rank);
    }
    ranks[position++] = rank;
  }
  const count = Math.max(1, Math.min(partitions, firstSeen.size));
  const groups: AnyBulkWriteOperation<T>[][] = Array.from({ length: count }, () => []);
  for (let index = 0; index < ops.length; index++) {
    // Contiguous ranges of documents, by first appearance.
    const group = Math.floor((ranks[index] * count) / firstSeen.size);
    groups[group]!.push(ops[index]!);
  }
  return groups;
}

export async function partitionedBulkWrite<T extends Document>(
  collection: Collection<T>,
  ops: AnyBulkWriteOperation<T>[],
  partitions: number = DEFAULT_PARTITIONS
): Promise<void> {
  if (ops.length === 0) return;
  const groups =
    ops.length >= MIN_OPS_TO_PARTITION && partitions > 1
      ? partitionBulkOpsById(ops, partitions)
      : null;
  if (!groups || groups.length <= 1) {
    await collection.bulkWrite(ops);
    return;
  }
  await runInLanes(groups, partitions, async (group) => {
    await collection.bulkWrite(group);
  });
}
