/**
 * County population plans freeze a state's realized demographic change before writes.
 * freezeCountyPopulationPlans reads all affected stocks together and rejects missing
 * or inconsistent coverage; the demographic journal owns publishing and recovery.
 */
import type { Db } from "mongodb";
import type { County } from "@/lib/db/types/county";
import type { DemographicFlowRegionInput } from "@/lib/demographics/flowJournal";
import {
  advanceCountyPopulations,
  COUNTY_COUNTRY_IDS,
  countyCountryForId,
  type CountyCountryId,
} from "./rules";
import {
  hasPopulationSubdivisionReference,
  loadPopulationSubdivisionReference,
} from "./subdivisionReference";
import { statesCollection } from "@/lib/db/repositories/states";
import { countiesCollection } from "@/lib/db/repositories/counties";

/** Identity retained on journal writes so reassigned targets cannot be overwritten. */
export function countyPopulationIdentity(
  stateId: string,
  id: string
): Pick<County, "countryId" | "stateId"> {
  const countryId = countyCountryForId(id);
  if (!countryId) throw new Error(`Invalid subdivision ID ${id}`);
  return { countryId, stateId };
}

export async function freezeCountyPopulationPlans(
  db: Db,
  regions: DemographicFlowRegionInput[],
  stateSnapshots?: readonly { _id: string; countryId: string; population?: number }[]
): Promise<{ regions: DemographicFlowRegionInput[]; counties?: County[] }> {
  const ids = new Set(regions.map((r) => r.regionId));
  const states = (
    stateSnapshots ??
    (await statesCollection<{ _id: string; countryId: CountyCountryId; population: number }>(db)
      .find(
        {
          _id: { $in: regions.map((r) => r.regionId) },
          countryId: { $in: [...COUNTY_COUNTRY_IDS] },
        },
        { projection: { _id: 1, countryId: 1, population: 1 } }
      )
      .toArray())
  ).flatMap((state) => {
    const countryId = COUNTY_COUNTRY_IDS.find((id) => id === state.countryId);
    return countryId &&
      ids.has(state._id) &&
      hasPopulationSubdivisionReference(state._id, countryId)
      ? [{ ...state, countryId }]
      : [];
  });
  if (!states.length) return { regions };
  const [counties, references] = await Promise.all([
    countiesCollection(db)
      .find(
        { stateId: { $in: states.map((s) => s._id) }, countryId: { $in: [...COUNTY_COUNTRY_IDS] } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            stateId: 1,
            population: 1,
            baselinePopulation: 1,
            populationFlowStamp: 1,
          },
        }
      )
      .toArray(),
    Promise.all(
      states.map((state) => loadPopulationSubdivisionReference(state._id, state.countryId))
    ),
  ]);
  const countiesByState = new Map<string, typeof counties>();
  for (const c of counties) {
    const list = countiesByState.get(c.stateId);
    if (list) list.push(c);
    else countiesByState.set(c.stateId, [c]);
  }
  const plans = new Map<string, ReturnType<typeof advanceCountyPopulations>>();
  const inputs = new Map(regions.map((r) => [r.regionId, r]));
  for (let si = 0; si < states.length; si++) {
    const state = states[si];
    const rows = countiesByState.get(state._id) ?? [];
    const reference = references[si];
    const ids = new Set(rows.map((c) => c._id));
    if (
      rows.length !== reference.length ||
      reference.some((c) => !ids.has(c.id)) ||
      rows.some(
        (c) => c.countryId !== state.countryId || countyCountryForId(c._id) !== state.countryId
      ) ||
      rows.reduce((n, c) => n + c.population, 0) !== state.population
    )
      throw new Error(`County populations not initialized or inconsistent for ${state._id}`);
    const nextPopulation = inputs.get(state._id)!.stateAfter.population;
    const currentPopulations = rows.map((c) => ({ id: c._id, population: c.population }));
    if (nextPopulation === state.population) {
      plans.set(state._id, currentPopulations);
      continue;
    }
    const refPopById = new Map(reference.map((r) => [r.id, r.population]));
    plans.set(
      state._id,
      advanceCountyPopulations(
        currentPopulations,
        nextPopulation,
        rows.map((c) => ({
          id: c._id,
          population: c.baselinePopulation ?? refPopById.get(c._id)!,
        }))
      )
    );
  }
  const planned = regions.map((region) => {
    const countyPopulationsAfter = plans.get(region.regionId);
    return countyPopulationsAfter
      ? {
          ...region,
          countyPopulationsAfter,
          stateAfter: {
            ...region.stateAfter,
            population: countyPopulationsAfter.reduce((n, c) => n + c.population, 0),
          },
        }
      : region;
  });
  return { regions: planned, counties };
}
