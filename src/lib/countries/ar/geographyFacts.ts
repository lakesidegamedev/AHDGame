import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for Argentina (AR).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const AR_CONTINENT: Continent = "South America";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const AR_ISO_NUMERIC = "032";

export const AR_UN_MEMBER_SINCE = 1945;

export const AR_WORLD_REGION: WorldEntityRegion = "americas";

export const AR_NPP_CAPITAL_STATE = "AR_BA";

export const AR_MAP_ANCHOR: [number, number] = [-63.62, -38.42];

export const AR_ADJACENCY_MAP: AdjacencyMap = {
  AR_BA: ["AR_COR", "AR_SFE", "AR_CUY", "AR_PAT"],
  AR_COR: ["AR_BA", "AR_SFE", "AR_CUY", "AR_NOA"],
  AR_SFE: ["AR_BA", "AR_COR", "AR_NOA", "AR_NEA"],
  AR_CUY: ["AR_BA", "AR_COR", "AR_NOA", "AR_PAT"],
  AR_NOA: ["AR_COR", "AR_SFE", "AR_CUY", "AR_NEA"],
  AR_NEA: ["AR_SFE", "AR_NOA"],
  AR_PAT: ["AR_BA", "AR_CUY"],
};

export const AR_REGION_NAMES: Record<string, string> = {
  AR_BA: "Buenos Aires & Pampa",
  AR_COR: "Cordoba",
  AR_SFE: "Santa Fe & Litoral",
  AR_CUY: "Cuyo",
  AR_NOA: "Northwest",
  AR_NEA: "Northeast",
  AR_PAT: "Patagonia",
};

export const AR_MAP_REGISTRY: CountryMapConfig = {
  countryId: "AR",
  name: "Argentina",
  overviewPath: "/country/ar",
  mapPath: "/country/ar/map",
  hasRegionMap: false,
};

export const AR_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 8_300_000,
  },
];
