import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for South Korea (KR).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const KR_CONTINENT: Continent = "Asia";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const KR_ISO_NUMERIC = "410";

export const KR_UN_MEMBER_SINCE = 1991;

export const KR_WORLD_REGION: WorldEntityRegion = "asia";

export const KR_NPP_CAPITAL_STATE = "KR_SEO";

export const KR_MAP_ANCHOR: [number, number] = [127.77, 35.91];

export const KR_ADJACENCY_MAP: AdjacencyMap = {
  KR_SEO: ["KR_GYE"],
  KR_GYE: ["KR_SEO", "KR_GAN", "KR_CHU"],
  KR_GAN: ["KR_GYE", "KR_CHU", "KR_BUS"],
  KR_CHU: ["KR_GYE", "KR_GAN", "KR_BUS", "KR_JEO"],
  KR_BUS: ["KR_GAN", "KR_CHU", "KR_JEO"],
  KR_JEO: ["KR_CHU", "KR_BUS"],
};

export const KR_REGION_NAMES: Record<string, string> = {
  KR_SEO: "Seoul Capital Area",
  KR_GYE: "Gyeonggi",
  KR_BUS: "Yeongnam",
  KR_JEO: "Honam & Jeju",
  KR_CHU: "Chungcheong",
  KR_GAN: "Gangwon",
};

export const KR_MAP_REGISTRY: CountryMapConfig = {
  countryId: "KR",
  name: "South Korea",
  overviewPath: "/country/kr",
  mapPath: "/country/kr/map",
  hasRegionMap: false,
};

export const KR_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 28_000_000,
  },
];
