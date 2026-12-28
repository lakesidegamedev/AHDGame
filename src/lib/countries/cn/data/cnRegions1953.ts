/**
 * SEED INDEPENDENCE , DO NOT DERIVE FROM ANOTHER ERA.
 * Each era seed is self-contained. This file MUST NOT import and transform
 * another era's region data. All values are authored for 1953 directly.
 * Type-only imports are allowed.
 *
 * PRC macro-regions for the 1953-default preset.
 * The 7 game macro-regions are structurally stable; era-specific values are
 * 1953-census population (582M total), ~1953 regional GDP in millions of yuan,
 * and an approximate seat distribution from the 1954 First NPC (1,226 deputies).
 *
 * NOTE: Tibet (XZ) and Xinjiang (XJ) are included in the XN/XB macro-regions;
 * 1953 China elections were top-down, so NPC seats model formal allocation, not
 * competitive elections.
 */
import type { State } from "@/lib/db/types/state";

export const cnRegions1953: State[] = [
  {
    _id: "DB",
    countryId: "CN",
    regionType: "state",
    name: "Dongbei (Northeast)",
    population: 42_000_000,
    gdp: 18_743,
    houseDistricts: 88,
    stateSenateSeats: 270,
    region: "Northeast",
    votingSystem: "fptp",
  },
  {
    _id: "HB",
    countryId: "CN",
    regionType: "state",
    name: "Huabei (North China)",
    population: 61_000_000,
    gdp: 11_715,
    houseDistricts: 129,
    stateSenateSeats: 395,
    region: "North",
    votingSystem: "fptp",
  },
  {
    _id: "HD",
    countryId: "CN",
    regionType: "state",
    name: "Huadong (East China)",
    population: 180_000_000,
    gdp: 25_771,
    houseDistricts: 379,
    stateSenateSeats: 1_164,
    region: "East",
    votingSystem: "fptp",
  },
  {
    _id: "HZ",
    countryId: "CN",
    regionType: "state",
    name: "Huazhong (Central China)",
    population: 105_000_000,
    gdp: 8_199,
    houseDistricts: 215,
    stateSenateSeats: 678,
    region: "Central",
    votingSystem: "fptp",
  },
  {
    _id: "HN",
    countryId: "CN",
    regionType: "state",
    name: "Huanan (South China)",
    population: 56_000_000,
    gdp: 7_028,
    houseDistricts: 118,
    stateSenateSeats: 362,
    region: "South",
    votingSystem: "fptp",
  },
  {
    _id: "XN",
    countryId: "CN",
    regionType: "state",
    name: "Xinan (Southwest)",
    population: 104_000_000,
    gdp: 6_443,
    houseDistricts: 219,
    stateSenateSeats: 673,
    region: "Southwest",
    votingSystem: "fptp",
  },
  {
    _id: "XB",
    countryId: "CN",
    regionType: "state",
    name: "Xibei (Northwest)",
    population: 37_000_000,
    gdp: 4_101,
    houseDistricts: 78,
    stateSenateSeats: 239,
    region: "Northwest",
    votingSystem: "fptp",
  },
];

export default cnRegions1953;
