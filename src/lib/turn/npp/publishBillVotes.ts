import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import type { NPP, NppMemoryEvent, NPPVotePrediction } from "@/lib/db/types";
import { withSessionDb } from "@/lib/db/sessionDb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { nppVotePredictionsCollection } from "@/lib/db/repositories/nppVotePredictions";
import { INTEREST_VOTE_FAVORABILITY_COST } from "@/lib/nppAutonomy/v6/rules/businessInterest";
import { NPP_MEMORY_MAX_EVENTS } from "@/lib/nppAutonomy/v7/rules/politicalMemory";

export interface NppBillVotePublication {
  billId: ObjectId;
  status: string;
  observedVotes: Record<string, unknown>;
  setFields: Record<string, unknown>;
  incFields: Record<string, number>;
  predictions: Pick<
    NPPVotePrediction,
    "nppId" | "forces" | "donorsLabel" | "verdict" | "resolvedVote"
  >[];
  interestNppIds: ObjectId[];
  /** Engine 7: atomic political-memory events folded into the same npps bulkWrite. */
  memoryEvents?: Array<{ nppId: ObjectId; events: NppMemoryEvent[] }>;
  votesCast: number;
}
const BILL_BATCH = 16;
const filter = (plan: NppBillVotePublication) => ({
  _id: plan.billId,
  status: plan.status,
  ...plan.observedVotes,
});

/** A bounded batch commits ballots, their explanation and the once-per-turn cost together. */
async function publishBatch(
  db: Db,
  plans: NppBillVotePublication[],
  turn: number,
  now: Date
): Promise<{ count: number; stale: ObjectId[] }> {
  return withSessionDb(db, async (db) => {
    const eligible = await billsCollection<Document>(db)
      .find({ $or: plans.map(filter) }, { projection: { _id: 1 } })
      .toArray();
    const ids = new Set(eligible.map((row) => String(row._id)));
    const accepted = plans.filter((plan) => ids.has(plan.billId.toHexString()));
    const stale = plans
      .filter((plan) => !ids.has(plan.billId.toHexString()))
      .map((plan) => plan.billId);
    if (accepted.length === 0) return { count: 0, stale };
    const updated = await billsCollection<Document>(db).bulkWrite(
      accepted.map((plan) => ({
        updateOne: {
          filter: filter(plan),
          update: { $set: plan.setFields, $inc: plan.incFields },
        },
      }))
    );
    if (updated.matchedCount !== accepted.length)
      throw new Error("Bill ballots changed during publication");
    const predictions = accepted.flatMap((plan) =>
      plan.predictions.map((prediction) => ({
        updateOne: {
          filter: { nppId: prediction.nppId, billId: plan.billId },
          update: {
            $set: {
              computedAtTurn: turn,
              forces: prediction.forces,
              donorsLabel: prediction.donorsLabel,
              verdict: prediction.verdict,
              resolvedVote: prediction.resolvedVote,
              updatedAt: now,
            },
            $setOnInsert: { nppId: prediction.nppId, billId: plan.billId, createdAt: now },
          },
          upsert: true,
        },
      }))
    );
    if (predictions.length) await nppVotePredictionsCollection(db).bulkWrite(predictions);
    const interests = [...new Set(accepted.flatMap((plan) => plan.interestNppIds.map(String)))];
    const eventsByNpp = new Map<string, NppMemoryEvent[]>();
    for (const plan of accepted) {
      for (const entry of plan.memoryEvents ?? []) {
        if (entry.events.length === 0) continue;
        const key = entry.nppId.toString();
        const existing = eventsByNpp.get(key) ?? [];
        existing.push(...entry.events);
        eventsByNpp.set(key, existing);
      }
    }
    const nppOps: AnyBulkWriteOperation<NPP>[] = interests.map((id) => ({
      updateOne: {
        filter: {
          _id: new ObjectId(id),
          $or: [
            { businessInterestVotePenaltyTurn: { $exists: false } },
            { businessInterestVotePenaltyTurn: { $lt: turn } },
          ],
        },
        update: [
          {
            $set: {
              businessInterestVotePenaltyTurn: turn,
              favorability: {
                $max: [
                  0,
                  {
                    $subtract: [{ $ifNull: ["$favorability", 0] }, INTEREST_VOTE_FAVORABILITY_COST],
                  },
                ],
              },
            },
          },
        ],
      },
    }));
    for (const [id, events] of eventsByNpp) {
      nppOps.push({
        updateOne: {
          filter: { _id: new ObjectId(id) },
          update: {
            $push: {
              politicalMemory: {
                $each: events,
                $slice: -NPP_MEMORY_MAX_EVENTS,
              },
            },
            $set: { updatedAt: now },
          },
        },
      });
    }
    if (nppOps.length) await nppsCollection(db).bulkWrite(nppOps);
    return { count: accepted.reduce((sum, plan) => sum + plan.votesCast, 0), stale };
  });
}
export async function publishNppBillVotes(
  db: Db,
  plans: NppBillVotePublication[],
  turn: number,
  now: Date,
  options?: { staleBillIds: Set<string> }
): Promise<number> {
  if (!Number.isSafeInteger(turn) || turn < 0) throw new Error("Invalid bill vote turn");
  let count = 0;
  for (let offset = 0; offset < plans.length; offset += BILL_BATCH) {
    const result = await publishBatch(db, plans.slice(offset, offset + BILL_BATCH), turn, now);
    count += result.count;
    for (const id of result.stale) options?.staleBillIds.add(id.toHexString());
  }
  return count;
}
