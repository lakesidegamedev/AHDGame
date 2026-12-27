import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for Taiwan (TW).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const TW_CONTINENT: Continent = "Asia";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const TW_ISO_NUMERIC = "158";

export const TW_WORLD_REGION: WorldEntityRegion = "asia";

export const TW_NPP_CAPITAL_STATE = "TW_NOR";

export const TW_MAP_ANCHOR: [number, number] = [120.96, 23.7];

export const TW_ADJACENCY_MAP: AdjacencyMap = {
  TW_NOR: ["TW_CEN", "TW_EAS"],
  TW_CEN: ["TW_NOR", "TW_SOU", "TW_EAS", "TW_OFF"],
  TW_SOU: ["TW_CEN", "TW_EAS", "TW_OFF"],
  TW_EAS: ["TW_NOR", "TW_CEN", "TW_SOU"],
  TW_OFF: ["TW_CEN", "TW_SOU"],
};

export const TW_REGION_NAMES: Record<string, string> = {
  TW_NOR: "Northern Taiwan",
  TW_CEN: "Central Taiwan",
  TW_SOU: "Southern Taiwan",
  TW_EAS: "Eastern Taiwan",
  TW_OFF: "Offshore Islands",
};

export const TW_MAP_REGISTRY: CountryMapConfig = {
  countryId: "TW",
  name: "Taiwan",
  overviewPath: "/country/tw",
  mapPath: "/country/tw/map",
  hasRegionMap: false,
};

export const TW_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 640_000,
  },
];
