import type { Db } from "mongodb";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { demographicDefaultsCollection } from "@/lib/db/repositories/demographicDefaults";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import type { StateDemographicGroup } from "@/lib/db/types/demographics";
import { electorateUnitsByRegion } from "@/lib/demographics/electorateWeights";
import { eraYearContextFromGameState } from "@/lib/era/context";

/** Countries whose regions must have census cells, per loaded electorate map. */
const fullSimCountriesByGroups = new WeakMap<object, ReadonlySet<string>>();

/**
 * P6d - each state's census electorate as voter units for electorate-weighted
 * approval, keyed by `${countryId}:${stateId}` so a cross-country state-ID
 * collision (CN HB / DE HB) never returns the wrong electorate. A background
 * country's state without census cells has no entry and its approval stays
 * unweighted; {@link weightingFor} throws for the same gap in a playable or
 * NPP-run country. Pass a Mongo filter to scope the read (e.g. `{ countryId }`
 * or `{ _id: { $in: stateIds, $nin: [...NATIONAL_SCOPE_IDS] }, countryId }`).
 */
export async function loadElectorateGroups(
  db: Db,
  filter: Record<string, unknown> = {}
): Promise<Map<string, StateDemographicGroup[]>> {
  const projection = {
    _id: 1,
    countryId: 1,
    layer1PositionOverrides: 1,
    layer1TurnoutOverrides: 1,
  };
  const [docs, defaultDocs, gameState, tiers] = await Promise.all([
    stateDemographicsCollection(db).find(filter, { projection }).toArray(),
    demographicDefaultsCollection(db).find(filter, { projection }).toArray(),
    getGameStateCollection(db).then((col) =>
      col.findOne(
        { _id: "current" },
        { projection: { preset: 1, currentYear: 1, startingYear: 1 } }
      )
    ),
    loadCountryTiers(db),
  ]);
  const groups = electorateUnitsByRegion(
    docs,
    new Map(defaultDocs.map((d) => [`${d.countryId}:${d._id}`, d])),
    { preset: gameState?.preset, ...eraYearContextFromGameState(gameState) }
  );
  fullSimCountriesByGroups.set(groups, new Set(tiers.fullSimulationIds));
  return groups;
}

/**
 * Build the optional `weighting` arg for a state from a composite-keyed group map.
 * A region with no census is unweighted only in a background country; in a
 * playable or NPP-run country it is missing data and throws.
 */
export function weightingFor(
  groupsByState: Map<string, StateDemographicGroup[]>,
  countryId: string,
  stateId: string
): { groups: StateDemographicGroup[] } | undefined {
  const groups = groupsByState.get(`${countryId}:${stateId}`);
  if (groups && groups.length > 0) return { groups };
  if (fullSimCountriesByGroups.get(groupsByState)?.has(countryId)) {
    throw new Error(`Approval weighting: no census electorate for ${countryId}:${stateId}`);
  }
  return undefined;
}
