import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for Saudi Arabia (SA).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const SA_CONTINENT: Continent = "Asia";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const SA_ISO_NUMERIC = "682";

export const SA_UN_MEMBER_SINCE = 1945;

export const SA_WORLD_REGION: WorldEntityRegion = "asia";

export const SA_NPP_CAPITAL_STATE = "SA_RIY";

export const SA_MAP_ANCHOR: [number, number] = [45.08, 23.89];

export const SA_ADJACENCY_MAP: AdjacencyMap = {
  SA_RIY: ["SA_MEK", "SA_EAS", "SA_MAD", "SA_NOR"],
  SA_MEK: ["SA_RIY", "SA_MAD"],
  SA_EAS: ["SA_RIY", "SA_NOR"],
  SA_MAD: ["SA_RIY", "SA_MEK", "SA_NOR"],
  SA_NOR: ["SA_RIY", "SA_EAS", "SA_MAD"],
};

export const SA_REGION_NAMES: Record<string, string> = {
  SA_RIY: "Riyadh Region",
  SA_MEK: "Makkah & Western",
  SA_EAS: "Eastern Province",
  SA_MAD: "Madinah & Hejaz",
  SA_NOR: "Northern Provinces",
};

export const SA_MAP_REGISTRY: CountryMapConfig = {
  countryId: "SA",
  name: "Saudi Arabia",
  overviewPath: "/country/sa",
  mapPath: "/country/sa/map",
  hasRegionMap: false,
};

export const SA_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 62_000,
  },
];
