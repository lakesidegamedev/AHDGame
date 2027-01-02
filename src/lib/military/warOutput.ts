import type { Db } from "mongodb";
import type { Crisis } from "@/lib/db/types/crisis";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { warDamageByCountry } from "@/lib/military/warDamage";

/**
 * Output every plant in the host country loses at a fully mobile front, in
 * percent. Temporary: the plants stand, and work again once the fighting stops.
 */
export const WAR_OUTPUT_LOSS_MAX = 15;

const WAR_OUTPUT_PROJECTION = {
  name: 1,
  conflictId: 1,
  status: 1,
  hostCountry: 1,
  hostEntities: 1,
  control: 1,
  controlStart: 1,
} as const;

type WarOutputConflict = Pick<
  ConflictDoc,
  | "_id"
  | "name"
  | "conflictId"
  | "status"
  | "hostCountry"
  | "hostEntities"
  | "control"
  | "controlStart"
>;

/** A war's output cut in the shape the crisis effect channel reads. */
export type WarOutputCut = Pick<
  Crisis,
  | "name"
  | "scope"
  | "countryIds"
  | "regionIds"
  | "effects"
  | "startTurn"
  | "durationTurns"
  | "v2Output"
> & { _id: string; href: string };

/**
 * One cut per country being fought over, from the war that has moved furthest
 * across it. Two wars on the same ground do not stack, as with the roads.
 */
export function warOutputCuts(conflicts: readonly WarOutputConflict[]): WarOutputCut[] {
  const worst = new Map<string, { progress: number; conflict: WarOutputConflict }>();
  for (const conflict of conflicts) {
    for (const [host, damage] of warDamageByCountry([conflict])) {
      if (damage.frontProgress > (worst.get(host)?.progress ?? 0))
        worst.set(host, { progress: damage.frontProgress, conflict });
    }
  }
  return [...worst].map(([host, { progress, conflict }]) => ({
    _id: `${conflict._id}:${host}`,
    href: `/world/conflicts/${conflict.conflictId}`,
    name: conflict.name,
    scope: "country",
    countryIds: [host],
    regionIds: [],
    effects: [],
    startTurn: 0,
    durationTurns: null,
    v2Output: {
      routedTurn: 0,
      productionCuts: [{ sectorType: null, points: -WAR_OUTPUT_LOSS_MAX * progress }],
    },
  }));
}

/** One small read of the live wars; empty in a world at peace. */
export async function loadWarOutputCuts(db: Db): Promise<WarOutputCut[]> {
  const conflicts = await conflictsCollection<WarOutputConflict>(db)
    .find({ status: { $ne: "resolved" } }, { projection: WAR_OUTPUT_PROJECTION })
    .toArray();
  return warOutputCuts(conflicts as WarOutputConflict[]);
}
