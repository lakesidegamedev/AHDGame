import type { Db } from "mongodb";
import type { State } from "@/lib/db/types/state";
import { getHouseSeats } from "@/lib/constants/states";
import { admittedStateIdsAsOf, TERRITORY_ADMISSIONS } from "@/lib/elections/statehoodAdmission";
import { NUMERIC_BSON_TYPE } from "@/lib/db/queryHelpers";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { isRpMode, rpRegionsForCountry } from "@/lib/world/rp/rpModeManifest";

/**
 * Load the set of US state ids that currently host full state politics
 * (era apportionment + mid-game admissions, or RP macro-regions in RP mode).
 */
export async function loadUsPoliticalStateIds(db: Db): Promise<{
  preset: string | undefined;
  currentYear: number;
  admittedIds: Set<string>;
  politicalIds: Set<string>;
  /** Full states, DC, and playable US territories with resident party politics. */
  residentPoliticalIds: Set<string>;
}> {
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { preset: 1, currentYear: 1, regionMode: 1 } }
  );
  const preset = gameState?.preset;
  const currentYear = gameState?.currentYear ?? Number.POSITIVE_INFINITY;
  if (isRpMode(gameState?.regionMode)) {
    const usMacroIds = rpRegionsForCountry("US").map((r) => r.id);
    const changedStates = await statesCollection(db)
      .find<Pick<State, "_id" | "countryId">>(
        {
          countryId: { $ne: "US" },
          _id: { $in: usMacroIds },
          regionalAccession: { $exists: true },
        },
        { projection: { _id: 1, countryId: 1 } }
      )
      .toArray();
    const admittedIds = new Set<string>(usMacroIds);
    const politicalIds = new Set<string>(usMacroIds);
    const residentPoliticalIds = new Set<string>(usMacroIds);
    for (const state of changedStates) {
      if (state.countryId == null || state.countryId === "US") continue;
      admittedIds.delete(state._id);
      politicalIds.delete(state._id);
      residentPoliticalIds.delete(state._id);
    }
    return { preset, currentYear, admittedIds, politicalIds, residentPoliticalIds };
  }
  const presetStates = Object.keys(getHouseSeats(preset));
  const territorialIds = TERRITORY_ADMISSIONS.map((territory) => territory.stateId);
  const changedStates = await statesCollection(db)
    .find<Pick<State, "_id" | "admittedYear" | "countryId">>(
      {
        $or: [
          { countryId: "US", admittedYear: { $type: NUMERIC_BSON_TYPE } },
          {
            countryId: { $ne: "US" },
            _id: { $in: [...new Set([...presetStates, ...territorialIds])] },
            regionalAccession: { $exists: true },
          },
        ],
      },
      { projection: { _id: 1, admittedYear: 1, countryId: 1 } }
    )
    .toArray();
  const admittedIds = new Set(
    admittedStateIdsAsOf(
      changedStates.filter((state) => state.countryId == null || state.countryId === "US"),
      currentYear
    )
  );
  const politicalIds = new Set<string>([...presetStates, ...admittedIds]);
  const residentPoliticalIds = new Set<string>([...politicalIds, "DC", ...territorialIds]);
  for (const state of changedStates) {
    if (state.countryId == null || state.countryId === "US") continue;
    politicalIds.delete(state._id);
    residentPoliticalIds.delete(state._id);
  }
  return { preset, currentYear, admittedIds, politicalIds, residentPoliticalIds };
}

/** Player-facing reject copy for a US region without territorial or state politics. */
export function unplayableTerritoryHomeError(stateName: string): string {
  return `${stateName} cannot be chosen as a political home region.`;
}
