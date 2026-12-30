import type { State } from "@/lib/db/types/state";

/**
 * South Africa macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `ZA_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 63,800,000
 * - Nominal GDP: 9,585,563 million ZAR ($518B at 18.52 ZAR/USD; IMF WEO 2027 projection)
 * - National Assembly: 400 seats (closed-list PR)
 * - National Council of Provinces: 90 seats (10 delegates per each of 9 provinces)
 */
export const zaRegions2027: State[] = [
  {
    _id: "ZA_GAU",
    countryId: "ZA",
    regionType: "state",
    name: "Gauteng",
    population: 16_500_000,
    gdp: 3_256_663,
    houseDistricts: 104,
    stateSenateSeats: 10,
    region: "Central",
    votingSystem: "fptp",
  },
  {
    _id: "ZA_WCP",
    countryId: "ZA",
    regionType: "state",
    name: "Western Cape",
    population: 7_600_000,
    gdp: 1_413_300,
    houseDistricts: 48,
    stateSenateSeats: 10,
    region: "Southwest",
    votingSystem: "fptp",
  },
  {
    _id: "ZA_KZN",
    countryId: "ZA",
    regionType: "state",
    name: "KwaZulu-Natal",
    population: 12_800_000,
    gdp: 1_573_000,
    houseDistricts: 80,
    stateSenateSeats: 10,
    region: "East",
    votingSystem: "fptp",
  },
  {
    _id: "ZA_ECP",
    countryId: "ZA",
    regionType: "state",
    name: "Eastern Cape & Karoo",
    population: 9_100_000,
    gdp: 1_007_700,
    houseDistricts: 57,
    stateSenateSeats: 20,
    region: "South",
    votingSystem: "fptp",
  },
  {
    _id: "ZA_NOR",
    countryId: "ZA",
    regionType: "state",
    name: "Limpopo & Highveld",
    population: 17_800_000,
    gdp: 2_334_900,
    houseDistricts: 111,
    stateSenateSeats: 40,
    region: "North",
    votingSystem: "fptp",
  },
];

export default zaRegions2027;
