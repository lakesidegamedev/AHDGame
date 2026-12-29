import type { State } from "@/lib/db/types/state";

/**
 * Iran macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `IR_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 90,000,000
 * - Nominal GDP: 13,331,808,000 million IRR ($317B at 42,000 IRR/USD; IMF WEO 2027 projection)
 * - Majlis (Islamic Consultative Assembly): 290 seats (unicameral)
 */
export const irRegions2027: State[] = [
  {
    _id: "IR_TEH",
    countryId: "IR",
    regionType: "state",
    name: "Tehran & Alborz",
    population: 24_000_000,
    gdp: 4_761_808_000,
    houseDistricts: 80,
    stateSenateSeats: 0,
    region: "Capital",
    votingSystem: "fptp",
  },
  {
    _id: "IR_KHU",
    countryId: "IR",
    regionType: "state",
    name: "Khuzestan & Gulf",
    population: 12_000_000,
    gdp: 3_174_000_000,
    houseDistricts: 38,
    stateSenateSeats: 0,
    region: "Southwest",
    votingSystem: "fptp",
  },
  {
    _id: "IR_ISF",
    countryId: "IR",
    regionType: "state",
    name: "Isfahan & Fars",
    population: 19_000_000,
    gdp: 2_381_000_000,
    houseDistricts: 62,
    stateSenateSeats: 0,
    region: "Central",
    votingSystem: "fptp",
  },
  {
    _id: "IR_KHO",
    countryId: "IR",
    regionType: "state",
    name: "Khorasan & East",
    population: 18_000_000,
    gdp: 1_587_000_000,
    houseDistricts: 56,
    stateSenateSeats: 0,
    region: "East",
    votingSystem: "fptp",
  },
  {
    _id: "IR_AZE",
    countryId: "IR",
    regionType: "state",
    name: "Azerbaijan & Caspian",
    population: 17_000_000,
    gdp: 1_428_000_000,
    houseDistricts: 54,
    stateSenateSeats: 0,
    region: "Northwest",
    votingSystem: "fptp",
  },
];

export default irRegions2027;
