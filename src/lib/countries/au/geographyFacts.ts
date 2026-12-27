import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for Australia (AU).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const AU_CONTINENT: Continent = "Oceania";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const AU_ISO_NUMERIC = "036";

export const AU_UN_MEMBER_SINCE = 1945;

export const AU_WORLD_REGION: WorldEntityRegion = "pacific";

export const AU_NPP_CAPITAL_STATE = "AU_ACT";

export const AU_MAP_ANCHOR: [number, number] = [133.77, -25.27];

export const AU_ADJACENCY_MAP: AdjacencyMap = {
  AU_NSW: ["AU_VIC", "AU_QLD", "AU_SA", "AU_ACT"],
  AU_VIC: ["AU_NSW", "AU_SA", "AU_TAS"],
  AU_QLD: ["AU_NSW", "AU_SA", "AU_NT"],
  AU_WA: ["AU_SA", "AU_NT"],
  AU_SA: ["AU_WA", "AU_NT", "AU_QLD", "AU_NSW", "AU_VIC"],
  AU_TAS: ["AU_VIC"],
  AU_ACT: ["AU_NSW"],
  AU_NT: ["AU_WA", "AU_SA", "AU_QLD"],
};

export const AU_REGION_NAMES: Record<string, string> = {
  AU_NSW: "New South Wales",
  AU_VIC: "Victoria",
  AU_QLD: "Queensland",
  AU_WA: "Western Australia",
  AU_SA: "South Australia",
  AU_TAS: "Tasmania",
  AU_ACT: "Australian Capital Territory",
  AU_NT: "Northern Territory",
};

export const AU_MAP_REGISTRY: CountryMapConfig = {
  countryId: "AU",
  name: "Australia",
  overviewPath: "/country/au",
  mapPath: "/country/au/map",
  hasRegionMap: false,
};

export const AU_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 92_000,
  },
];
