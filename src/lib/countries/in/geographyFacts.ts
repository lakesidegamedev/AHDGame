import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for India (IN).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const IN_CONTINENT: Continent = "Asia";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const IN_ISO_NUMERIC = "356";

export const IN_UN_MEMBER_SINCE = 1945;

export const IN_WORLD_REGION: WorldEntityRegion = "asia";

export const IN_NPP_CAPITAL_STATE = "IN_NOR";

export const IN_MAP_ANCHOR: [number, number] = [78.96, 22.59];

export const IN_ADJACENCY_MAP: AdjacencyMap = {
  IN_NOR: ["IN_WES", "IN_CEN", "IN_EAS"],
  IN_WES: ["IN_NOR", "IN_CEN", "IN_SOU"],
  IN_SOU: ["IN_WES", "IN_CEN", "IN_EAS"],
  IN_EAS: ["IN_NOR", "IN_CEN", "IN_SOU", "IN_NE"],
  IN_CEN: ["IN_NOR", "IN_WES", "IN_SOU", "IN_EAS"],
  IN_NE: ["IN_EAS"],
};

export const IN_REGION_NAMES: Record<string, string> = {
  IN_NOR: "North India",
  IN_WES: "West India",
  IN_SOU: "South India",
  IN_EAS: "East India",
  IN_CEN: "Central India",
  IN_NE: "Northeast India",
};

export const IN_MAP_REGISTRY: CountryMapConfig = {
  countryId: "IN",
  name: "India",
  overviewPath: "/country/in",
  mapPath: "/country/in/map",
  hasRegionMap: false,
};

export const IN_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 142_000,
  },
];
