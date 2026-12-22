import type { Collection, Document, ObjectId } from "mongodb";
import type { GuardKind } from "./policy";

export interface HistoryGuard {
  groupField: string;
  kind: GuardKind;
}

// 1M+ corporationHistory rows: the per-corp latest-row window needs more than
// 30s on the production host, and the daily job has no caller waiting on it.
const GUARD_SELECTION_MS = 180_000;
const GUARD_RECHECK_MS = 10_000;

function validHistoryRow(groupField: string, timeKey: string): Document {
  return {
    $and: [{ $eq: [{ $type: `$${groupField}` }, "objectId"] }, { $isNumber: `$${timeKey}` }],
  };
}

interface GuardSelection {
  candidates: { _id: ObjectId }[];
  counts: { old: number; protected: number }[];
}

/** One guard calculation per pass. Apply the cap after removing extrema and ties. */
export async function selectGuardedHistory(
  col: Pick<Collection, "aggregate">,
  { groupField, kind }: HistoryGuard,
  timeKey: string,
  cutoff: number,
  limit: number
): Promise<{ ids: ObjectId[]; old: number; protected: number }> {
  if (!Number.isSafeInteger(cutoff) || cutoff <= 1) {
    return { ids: [], old: 0, protected: 0 };
  }
  const [selected] = await col
    .aggregate<GuardSelection>(
      [
        { $project: { [groupField]: 1, [timeKey]: 1 } },
        { $match: { $expr: validHistoryRow(groupField, timeKey) } },
        {
          $setWindowFields: {
            partitionBy: `$${groupField}`,
            sortBy: { [timeKey]: kind === "MAX_PER_GROUP" ? -1 : 1 },
            output: { guardRank: { $rank: {} } },
          },
        },
        { $match: { [timeKey]: { $lt: cutoff } } },
        {
          $facet: {
            candidates: [
              { $match: { guardRank: { $gt: 1 } } },
              { $limit: limit },
              { $project: { _id: 1 } },
            ],
            counts: [
              {
                $group: {
                  _id: null,
                  old: { $sum: 1 },
                  protected: { $sum: { $cond: [{ $eq: ["$guardRank", 1] }, 1, 0] } },
                },
              },
            ],
          },
        },
      ],
      { allowDiskUse: true, maxTimeMS: GUARD_SELECTION_MS }
    )
    .toArray();
  return {
    ids: selected?.candidates.map(({ _id }) => _id) ?? [],
    old: selected?.counts[0]?.old ?? 0,
    protected: selected?.counts[0]?.protected ?? 0,
  };
}

/** Recheck only archived identities, with an indexed lookup restricted to each row's group. */
export async function stillPrunableHistoryIds(
  col: Pick<Collection, "aggregate" | "collectionName">,
  { groupField, kind }: HistoryGuard,
  timeKey: string,
  snapshots: readonly Document[]
): Promise<ObjectId[]> {
  const rows = await col
    .aggregate<{ _id: ObjectId }>(
      [
        { $match: { _id: { $in: snapshots.map((row) => row._id) } } },
        { $project: { [groupField]: 1, [timeKey]: 1 } },
        { $match: { $expr: validHistoryRow(groupField, timeKey) } },
        {
          $lookup: {
            from: col.collectionName,
            localField: groupField,
            foreignField: groupField,
            let: { candidateTurn: `$${timeKey}` },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      {
                        [kind === "MAX_PER_GROUP" ? "$gt" : "$lt"]: [
                          `$${timeKey}`,
                          "$$candidateTurn",
                        ],
                      },
                      validHistoryRow(groupField, timeKey),
                    ],
                  },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: "retainedWitness",
          },
        },
        { $match: { "retainedWitness.0": { $exists: true } } },
        { $project: { _id: 1 } },
      ],
      { maxTimeMS: GUARD_RECHECK_MS }
    )
    .toArray();
  return rows.map(({ _id }) => _id);
}
