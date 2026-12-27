import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for South Africa (ZA).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const ZA_CONTINENT: Continent = "Africa";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const ZA_ISO_NUMERIC = "710";

export const ZA_UN_MEMBER_SINCE = 1945;

export const ZA_WORLD_REGION: WorldEntityRegion = "africa";

export const ZA_NPP_CAPITAL_STATE = "ZA_GAU";

export const ZA_MAP_ANCHOR: [number, number] = [24.67, -28.48];

export const ZA_ADJACENCY_MAP: AdjacencyMap = {
  ZA_GAU: ["ZA_NOR", "ZA_KZN", "ZA_ECP"],
  ZA_WCP: ["ZA_ECP"],
  ZA_KZN: ["ZA_GAU", "ZA_ECP", "ZA_NOR"],
  ZA_ECP: ["ZA_WCP", "ZA_KZN", "ZA_GAU", "ZA_NOR"],
  ZA_NOR: ["ZA_GAU", "ZA_KZN", "ZA_ECP"],
};

export const ZA_REGION_NAMES: Record<string, string> = {
  ZA_GAU: "Gauteng",
  ZA_WCP: "Western Cape",
  ZA_KZN: "KwaZulu-Natal",
  ZA_ECP: "Eastern Cape & Karoo",
  ZA_NOR: "Limpopo & Highveld",
};

export const ZA_MAP_REGISTRY: CountryMapConfig = {
  countryId: "ZA",
  name: "South Africa",
  overviewPath: "/country/za",
  mapPath: "/country/za/map",
  hasRegionMap: false,
};

export const ZA_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 68_000,
  },
];
