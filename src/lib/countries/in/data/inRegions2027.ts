import type { State } from "@/lib/db/types/state";

/**
 * India macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `IN_*` so there is zero collision with US state `IN` (Indiana).
 *
 * Totals:
 * - Population: 1,450,000,000
 * - Nominal GDP: 375,000,000 million INR (~$4.49T USD at 83.5 INR/USD)
 * - Lok Sabha: 543 seats (single-member FPTP)
 * - Rajya Sabha: 245 seats (Council of States)
 */
export const inRegions2027: State[] = [
  {
    _id: "IN_NOR",
    countryId: "IN",
    regionType: "state",
    name: "North India",
    population: 420_000_000,
    gdp: 85_000_000,
    houseDistricts: 151,
    stateSenateSeats: 68,
    region: "North",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "agriculture", secondary: "construction" },
  },
  {
    _id: "IN_WES",
    countryId: "IN",
    regionType: "state",
    name: "West India",
    population: 205_000_000,
    gdp: 92_000_000,
    houseDistricts: 76,
    stateSenateSeats: 34,
    region: "West",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "financial", secondary: "chemical_industries" },
  },
  {
    _id: "IN_SOU",
    countryId: "IN",
    regionType: "state",
    name: "South India",
    population: 275_000_000,
    gdp: 110_000_000,
    houseDistricts: 129,
    stateSenateSeats: 58,
    region: "South",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "technology", secondary: "manufacturing" },
  },
  {
    _id: "IN_EAS",
    countryId: "IN",
    regionType: "state",
    name: "East India",
    population: 350_000_000,
    gdp: 48_000_000,
    houseDistricts: 122,
    stateSenateSeats: 53,
    region: "East",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "extraction", secondary: "agriculture" },
  },
  {
    _id: "IN_CEN",
    countryId: "IN",
    regionType: "state",
    name: "Central India",
    population: 145_000_000,
    gdp: 28_000_000,
    houseDistricts: 40,
    stateSenateSeats: 18,
    region: "Central",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "agriculture", secondary: "energy" },
  },
  {
    _id: "IN_NE",
    countryId: "IN",
    regionType: "state",
    name: "Northeast India",
    population: 55_000_000,
    gdp: 12_000_000,
    houseDistricts: 25,
    stateSenateSeats: 14,
    region: "Northeast",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "energy", secondary: "agriculture" },
  },
];

export default inRegions2027;
