/**
 * The states a presidential candidate can move to, named and priced.
 *
 * One definition, shared by every surface that offers a move: the primary
 * screen's camp control, the campaign manager's travel control, and the detail
 * builder behind both. Two lists would eventually quote two different prices
 * for the same journey.
 *
 * Named rather than left as two-letter codes because the pickers filter on the
 * name. Handed the code as the name, typing "Iowa" matched nothing.
 */

import type { Db } from "mongodb";
import type { State } from "@/lib/db/types/state";
import {
  ELECTORAL_VOTE_UNITS,
  getElectoralVoteUnits,
  getTravelActionCost,
} from "@/lib/constants/states";
import type { StateTravelOption } from "@/lib/elections/dto/campaignStatePresence";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";

export type { StateTravelOption };

/**
 * Every state that casts electoral votes under the modern map, deduplicated
 * across split units.
 *
 * This is the NAMING list: broad on purpose, so a state a candidate reached by
 * some other route still resolves to a name. What a player may CHOOSE is
 * `travelStateIds(preset)` — see below.
 */
export const TRAVEL_STATE_IDS = [...new Set(ELECTORAL_VOTE_UNITS.map((u) => u.stateId))];

/**
 * The states a player may actually be offered, for the apportionment preset the
 * world is running.
 *
 * Every route behind these pickers validates against
 * `getElectoralVoteUnits(preset)`, so a list built from the modern map offered
 * Alaska, Hawaii and DC on a 1953 world and the server answered "Invalid US
 * state code". One source for both sides of the same question.
 */
export function travelStateIds(preset: string | undefined): string[] {
  return [...new Set(getElectoralVoteUnits(preset).map((u) => u.stateId))];
}

export interface StateTravelOptions {
  options: StateTravelOption[];
  stateNameById: Record<string, string>;
  /** The apportionment preset the costs were priced against. */
  preset: string | undefined;
}

export async function loadStateTravelOptions(db: Db, preset?: string): Promise<StateTravelOptions> {
  const resolvedPreset =
    preset ??
    (await gameStateCollection<{ _id: string; preset?: string }>(db).findOne({ _id: "current" }))
      ?.preset;

  const states = await statesCollection(db)
    .find({ _id: { $in: TRAVEL_STATE_IDS } })
    .toArray();
  const nameById = new Map(states.map((s) => [s._id as string, s.name]));
  // A state that seceded no longer belongs to the US, so no candidate can move there.
  const usStateIds = new Set(
    (
      await statesCollection(db)
        .find({ _id: { $in: TRAVEL_STATE_IDS }, countryId: "US" }, { projection: { _id: 1 } })
        .toArray()
    ).map((s) => s._id as string)
  );
  const offered = (id: string) => usStateIds.size === 0 || usStateIds.has(id);

  const stateNameById: Record<string, string> = {};
  for (const stateId of TRAVEL_STATE_IDS) {
    stateNameById[stateId] = nameById.get(stateId) ?? stateId;
  }

  return {
    options: travelStateIds(resolvedPreset)
      .filter(offered)
      .map((id) => ({
        id,
        name: stateNameById[id],
        actionCost: getTravelActionCost(id, resolvedPreset),
      })),
    stateNameById,
    preset: resolvedPreset,
  };
}
