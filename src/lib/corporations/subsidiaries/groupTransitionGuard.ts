import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

type CorpWithTransitions = Pick<Corporation, "_id" | "pendingGroupTransitions">;

function transitionTouchesIds(
  corp: Pick<Corporation, "pendingGroupTransitions">,
  ids: ReadonlySet<string>
): boolean {
  return (corp.pendingGroupTransitions ?? []).some(
    (t) => ids.has(t.fromCorpId) || ids.has(t.toCorpId)
  );
}

/** True when any in-flight group merger or sector transfer covers either corporation. */
export async function hasPendingGroupTransitionBetween(
  db: Db,
  corpA: CorpWithTransitions,
  corpB: CorpWithTransitions
): Promise<boolean> {
  const ids = new Set([corpA._id.toString(), corpB._id.toString()]);
  if (transitionTouchesIds(corpA, ids) || transitionTouchesIds(corpB, ids)) return true;
  const others = await corporationsCollection(db)
    .find(
      { _id: { $nin: [corpA._id, corpB._id] }, pendingGroupTransitions: { $exists: true } },
      { projection: { _id: 1, pendingGroupTransitions: 1 } }
    )
    .toArray();
  return others.some((corp) => transitionTouchesIds(corp, ids));
}
