import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for Iran (IR).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const IR_CONTINENT: Continent = "Asia";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const IR_ISO_NUMERIC = "364";

export const IR_UN_MEMBER_SINCE = 1945;

export const IR_WORLD_REGION: WorldEntityRegion = "asia";

export const IR_NPP_CAPITAL_STATE = "IR_TEH";

export const IR_MAP_ANCHOR: [number, number] = [53.69, 32.43];

export const IR_ADJACENCY_MAP: AdjacencyMap = {
  IR_TEH: ["IR_AZE", "IR_ISF", "IR_KHO"],
  IR_KHU: ["IR_ISF", "IR_AZE"],
  IR_ISF: ["IR_TEH", "IR_KHU", "IR_KHO"],
  IR_KHO: ["IR_TEH", "IR_ISF"],
  IR_AZE: ["IR_TEH", "IR_KHU"],
};

export const IR_REGION_NAMES: Record<string, string> = {
  IR_TEH: "Tehran & Alborz",
  IR_KHU: "Khuzestan & Gulf",
  IR_ISF: "Isfahan & Fars",
  IR_KHO: "Khorasan & East",
  IR_AZE: "Azerbaijan & Caspian",
};

export const IR_MAP_REGISTRY: CountryMapConfig = {
  countryId: "IR",
  name: "Iran",
  overviewPath: "/country/ir",
  mapPath: "/country/ir/map",
  hasRegionMap: false,
};

export const IR_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 108_000_000,
  },
];
