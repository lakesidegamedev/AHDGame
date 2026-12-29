import type { State } from "@/lib/db/types/state";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { StateResourceCapacityEntry } from "@/lib/seeds/reference/stateResourceCapacity";

type SourceCountry = "UKR" | "BLR" | "BAL";

/** Each source region belongs to exactly one successor-compatible republic. */
export const COLD_WAR_REPUBLIC_SOURCES = [
  {
    id: "SU_UKR",
    name: "Ukrainian SSR",
    countryId: "UKR",
    regions: ["UKR_KYI", "UKR_WES", "UKR_POD", "UKR_DON", "UKR_DNI", "UKR_SOU"],
  },
  {
    id: "SU_BLR",
    name: "Byelorussian SSR",
    countryId: "BLR",
    regions: ["BLR_MIN", "BLR_HOM", "BLR_VIT", "BLR_MOG", "BLR_BRE", "BLR_GRO"],
  },
  { id: "SU_EE", name: "Estonian SSR", countryId: "BAL", regions: ["BAL_EST"] },
  { id: "SU_LV", name: "Latvian SSR", countryId: "BAL", regions: ["BAL_LVA"] },
  { id: "SU_LT", name: "Lithuanian SSR", countryId: "BAL", regions: ["BAL_LTU"] },
] as const;

/** Republics a preset opens as their own country instead of a part of the USSR. */
const SEPARATE_REPUBLICS: Readonly<Record<string, readonly SourceCountry[]>> = {
  "1953-default": [],
  "1979-default": ["UKR"],
};

/** The republics a new world with this preset seeds as regions of the USSR. */
export function unionRepublicsIn(preset: string) {
  const separate = SEPARATE_REPUBLICS[preset];
  if (!separate) return [];
  return COLD_WAR_REPUBLIC_SOURCES.filter((republic) => !separate.includes(republic.countryId));
}

/** A country whose regions a new Cold War world seeds as part of the USSR. */
export function isUnionRepublicIn(preset: string, countryId: string): boolean {
  return unionRepublicsIn(preset).some((republic) => republic.countryId === countryId);
}

export interface ColdWarRepublicAggregate {
  id: string;
  name: string;
  sourceCountryId: SourceCountry;
  sourceRegionIds: readonly string[];
  population: number;
  gdp: number;
  sourceHouseDistricts: number;
  resources: Partial<Record<ExtractableResource, number>>;
}

/** Aggregate authored data without deciding Union or republic seat allocations. */
export function aggregateColdWarRepublics(
  sourceRegions: readonly State[],
  capacity: Readonly<Record<string, StateResourceCapacityEntry>>
): ColdWarRepublicAggregate[] {
  const regions = new Map<string, State>();
  for (const region of sourceRegions) {
    if (regions.has(region._id)) throw new Error(`Duplicate source region: ${region._id}`);
    regions.set(region._id, region);
  }
  const used = new Set<string>();
  const aggregates = COLD_WAR_REPUBLIC_SOURCES.map((republic) => {
    let population = 0;
    let gdp = 0;
    let sourceHouseDistricts = 0;
    const resources: Partial<Record<ExtractableResource, number>> = {};
    for (const id of republic.regions) {
      if (used.has(id)) throw new Error(`Repeated manifest region: ${id}`);
      used.add(id);
      const region = regions.get(id);
      if (!region || region.countryId !== republic.countryId) {
        throw new Error(`Missing or wrongly owned source region: ${id}`);
      }
      population += region.population;
      gdp += region.gdp;
      sourceHouseDistricts += region.houseDistricts;
      const deposits = capacity[`${republic.countryId}:${id}`];
      if (deposits && deposits.countryId !== republic.countryId) {
        throw new Error(`Wrongly owned resource entry: ${id}`);
      }
      for (const [resource, value] of Object.entries(deposits?.resources ?? {})) {
        const key = resource as ExtractableResource;
        resources[key] = (resources[key] ?? 0) + value;
      }
    }
    return {
      id: republic.id,
      name: republic.name,
      sourceCountryId: republic.countryId,
      sourceRegionIds: republic.regions,
      population,
      gdp,
      sourceHouseDistricts,
      resources,
    };
  });
  for (const id of regions.keys()) {
    if (!used.has(id)) throw new Error(`Unmapped source region: ${id}`);
  }
  return aggregates;
}
