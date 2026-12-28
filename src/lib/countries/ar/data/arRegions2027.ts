import type { State } from "@/lib/db/types/state";

/**
 * Argentina macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `AR_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 47,000,000
 * - Nominal GDP: 750,000,000 million ARS (~$652B USD at 1,150 ARS/USD)
 * - Chamber of Deputies: 257 seats
 * - Senate of the Nation: 72 seats (3 per province + CABA across 24 jurisdictions)
 */
export const arRegions2027: State[] = [
  {
    _id: "AR_BA",
    countryId: "AR",
    regionType: "state",
    name: "Buenos Aires & Pampa",
    population: 21_300_000,
    gdp: 385_000_000,
    houseDistricts: 100,
    stateSenateSeats: 9,
    region: "Capital",
    votingSystem: "fptp",
  },
  {
    _id: "AR_COR",
    countryId: "AR",
    regionType: "state",
    name: "Cordoba",
    population: 4_000_000,
    gdp: 64_000_000,
    houseDistricts: 18,
    stateSenateSeats: 3,
    region: "Center",
    votingSystem: "fptp",
  },
  {
    _id: "AR_SFE",
    countryId: "AR",
    regionType: "state",
    name: "Santa Fe & Litoral",
    population: 5_100_000,
    gdp: 76_000_000,
    houseDistricts: 28,
    stateSenateSeats: 6,
    region: "East",
    votingSystem: "fptp",
  },
  {
    _id: "AR_CUY",
    countryId: "AR",
    regionType: "state",
    name: "Cuyo",
    population: 3_400_000,
    gdp: 44_000_000,
    houseDistricts: 21,
    stateSenateSeats: 9,
    region: "West",
    votingSystem: "fptp",
  },
  {
    _id: "AR_NOA",
    countryId: "AR",
    regionType: "state",
    name: "Northwest",
    population: 5_700_000,
    gdp: 54_000_000,
    houseDistricts: 39,
    stateSenateSeats: 18,
    region: "Northwest",
    votingSystem: "fptp",
  },
  {
    _id: "AR_NEA",
    countryId: "AR",
    regionType: "state",
    name: "Northeast",
    population: 4_500_000,
    gdp: 37_000_000,
    houseDistricts: 26,
    stateSenateSeats: 12,
    region: "Northeast",
    votingSystem: "fptp",
  },
  {
    _id: "AR_PAT",
    countryId: "AR",
    regionType: "state",
    name: "Patagonia",
    population: 3_000_000,
    gdp: 90_000_000,
    houseDistricts: 25,
    stateSenateSeats: 15,
    region: "South",
    votingSystem: "fptp",
  },
];

export default arRegions2027;
