import type { State } from "@/lib/db/types/state";

/**
 * Mexico macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `MX_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 131,500,000
 * - Nominal GDP: 37,500,000 million MXN (~$1.875T USD at 20.0 MXN/USD)
 * - Chamber of Deputies: 500 seats
 * - Senate of the Republic: 128 seats
 */
export const mxRegions2027: State[] = [
  {
    _id: "MX_CEN",
    countryId: "MX",
    regionType: "state",
    name: "Central & CDMX",
    population: 37_500_000,
    gdp: 12_800_000,
    houseDistricts: 142,
    stateSenateSeats: 32,
    region: "Central",
    votingSystem: "fptp",
  },
  {
    _id: "MX_NOR",
    countryId: "MX",
    regionType: "state",
    name: "Northern Border",
    population: 24_500_000,
    gdp: 9_200_000,
    houseDistricts: 94,
    stateSenateSeats: 24,
    region: "North",
    votingSystem: "fptp",
  },
  {
    _id: "MX_OCC",
    countryId: "MX",
    regionType: "state",
    name: "Bajio & West",
    population: 29_500_000,
    gdp: 8_100_000,
    houseDistricts: 112,
    stateSenateSeats: 28,
    region: "West",
    votingSystem: "fptp",
  },
  {
    _id: "MX_SUR",
    countryId: "MX",
    regionType: "state",
    name: "South & Pacific",
    population: 22_000_000,
    gdp: 3_500_000,
    houseDistricts: 84,
    stateSenateSeats: 24,
    region: "South",
    votingSystem: "fptp",
  },
  {
    _id: "MX_PEN",
    countryId: "MX",
    regionType: "state",
    name: "Gulf & Yucatan",
    population: 18_000_000,
    gdp: 3_900_000,
    houseDistricts: 68,
    stateSenateSeats: 20,
    region: "Southeast",
    votingSystem: "fptp",
  },
];

export default mxRegions2027;
