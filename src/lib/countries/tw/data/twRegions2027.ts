import type { State } from "@/lib/db/types/state";

/**
 * Taiwan macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `TW_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 23,300,000
 * - Nominal GDP: 35,045,920 million TWD ($1.10T at 32.0 TWD/USD; IMF WEO 2027 projection)
 * - Legislative Yuan: 113 seats (unicameral)
 */
export const twRegions2027: State[] = [
  {
    _id: "TW_NOR",
    countryId: "TW",
    regionType: "state",
    name: "Northern Taiwan",
    population: 10_700_000,
    gdp: 19_353_920,
    houseDistricts: 52,
    stateSenateSeats: 0,
    region: "North",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "technology", secondary: "financial" },
  },
  {
    _id: "TW_CEN",
    countryId: "TW",
    regionType: "state",
    name: "Central Taiwan",
    population: 5_800_000,
    gdp: 7_323_000,
    houseDistricts: 28,
    stateSenateSeats: 0,
    region: "Central",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "manufacturing", secondary: "agriculture" },
  },
  {
    _id: "TW_SOU",
    countryId: "TW",
    regionType: "state",
    name: "Southern Taiwan",
    population: 5_700_000,
    gdp: 7_192_000,
    houseDistricts: 26,
    stateSenateSeats: 0,
    region: "South",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "logistics", secondary: "chemical_industries" },
  },
  {
    _id: "TW_EAS",
    countryId: "TW",
    regionType: "state",
    name: "Eastern Taiwan",
    population: 850_000,
    gdp: 889_000,
    houseDistricts: 5,
    stateSenateSeats: 0,
    region: "East",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "agriculture", secondary: "energy" },
  },
  {
    _id: "TW_OFF",
    countryId: "TW",
    regionType: "state",
    name: "Offshore Islands",
    population: 250_000,
    gdp: 288_000,
    houseDistricts: 2,
    stateSenateSeats: 0,
    region: "Offshore",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "logistics", secondary: "retail" },
  },
];

export default twRegions2027;
