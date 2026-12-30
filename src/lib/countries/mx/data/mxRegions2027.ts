import type { State } from "@/lib/db/types/state";

/**
 * Mexico macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `MX_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 131,500,000
 * - Nominal GDP: 46,290,360 million MXN ($2.31T at 20.0 MXN/USD; IMF WEO 2027 projection)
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
    gdp: 15_800_360,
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
    gdp: 11_357_000,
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
    gdp: 9_999_000,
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
    gdp: 4_320_000,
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
    gdp: 4_814_000,
    houseDistricts: 68,
    stateSenateSeats: 20,
    region: "Southeast",
    votingSystem: "fptp",
  },
];

export default mxRegions2027;
