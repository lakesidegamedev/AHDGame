import type { AdjacencyMap } from "@/lib/constants/stateAdjacency";
import type { CountryMapConfig } from "@/lib/commodity-map/commodityMapRegistry";
import type { Continent } from "@/lib/constants/countryContinents";
import type { NormalAnchor } from "@/lib/era/metricCatalog";
import type { WorldEntityRegion } from "@/lib/world/worldEntityManifest";

/**
 * Geography facts for Mexico (MX).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const MX_CONTINENT: Continent = "North America";

/** ISO 3166-1 numeric. `ISO_NUMERIC_TO_COUNTRY` holds the inverse entry. */
export const MX_ISO_NUMERIC = "484";

export const MX_UN_MEMBER_SINCE = 1945;

export const MX_WORLD_REGION: WorldEntityRegion = "americas";

export const MX_NPP_CAPITAL_STATE = "MX_CEN";

export const MX_MAP_ANCHOR: [number, number] = [-102.55, 23.63];

export const MX_ADJACENCY_MAP: AdjacencyMap = {
  MX_CEN: ["MX_NOR", "MX_OCC", "MX_SUR", "MX_PEN"],
  MX_NOR: ["MX_CEN", "MX_OCC", "MX_PEN"],
  MX_OCC: ["MX_CEN", "MX_NOR", "MX_SUR"],
  MX_SUR: ["MX_CEN", "MX_OCC", "MX_PEN"],
  MX_PEN: ["MX_CEN", "MX_NOR", "MX_SUR"],
};

export const MX_REGION_NAMES: Record<string, string> = {
  MX_CEN: "Central & CDMX",
  MX_NOR: "Northern Border",
  MX_OCC: "Bajio & West",
  MX_SUR: "South & Pacific",
  MX_PEN: "Gulf & Yucatan",
};

export const MX_MAP_REGISTRY: CountryMapConfig = {
  countryId: "MX",
  name: "Mexico",
  overviewPath: "/country/mx",
  mapPath: "/country/mx/map",
  hasRegionMap: false,
};

export const MX_INCOME_ANCHORS: NormalAnchor[] = [
  {
    year: 2027,
    value: 156_000,
  },
];
