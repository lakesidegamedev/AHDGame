import type { State } from "@/lib/db/types/state";

/**
 * Australia states and territories for `2027-default` (continuity calibrations).
 * Prefixed `AU_*`.
 *
 * Totals:
 * - Population: 27,500,000
 * - Nominal GDP: 3,370,504 million AUD ($2.22T at 1.52 AUD/USD; IMF WEO 2027 projection)
 * - House of Representatives: 151 seats
 * - Senate: 76 seats (12 per state, 2 per territory)
 */
export const auRegions2027: State[] = [
  {
    _id: "AU_NSW",
    countryId: "AU",
    regionType: "state",
    name: "New South Wales",
    population: 8_550_000,
    gdp: 1_040_804,
    houseDistricts: 47,
    stateSenateSeats: 12,
    region: "East Coast",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "financial", secondary: "technology" },
  },
  {
    _id: "AU_VIC",
    countryId: "AU",
    regionType: "state",
    name: "Victoria",
    population: 7_050_000,
    gdp: 780_500,
    houseDistricts: 39,
    stateSenateSeats: 12,
    region: "Southeast",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "healthcare", secondary: "retail" },
  },
  {
    _id: "AU_QLD",
    countryId: "AU",
    regionType: "state",
    name: "Queensland",
    population: 5_650_000,
    gdp: 650_400,
    houseDistricts: 30,
    stateSenateSeats: 12,
    region: "Northeast",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "extraction", secondary: "agriculture" },
  },
  {
    _id: "AU_WA",
    countryId: "AU",
    regionType: "state",
    name: "Western Australia",
    population: 3_000_000,
    gdp: 532_200,
    houseDistricts: 15,
    stateSenateSeats: 12,
    region: "West",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "extraction", secondary: "energy" },
  },
  {
    _id: "AU_SA",
    countryId: "AU",
    regionType: "state",
    name: "South Australia",
    population: 1_900_000,
    gdp: 183_300,
    houseDistricts: 10,
    stateSenateSeats: 12,
    region: "South",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "defense", secondary: "agriculture" },
  },
  {
    _id: "AU_TAS",
    countryId: "AU",
    regionType: "state",
    name: "Tasmania",
    population: 580_000,
    gdp: 53_200,
    houseDistricts: 5,
    stateSenateSeats: 12,
    region: "South",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "energy", secondary: "agriculture" },
  },
  {
    _id: "AU_ACT",
    countryId: "AU",
    regionType: "state",
    name: "Australian Capital Territory",
    population: 480_000,
    gdp: 71_000,
    houseDistricts: 3,
    stateSenateSeats: 2,
    region: "Capital",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "defense", secondary: "technology" },
  },
  {
    _id: "AU_NT",
    countryId: "AU",
    regionType: "state",
    name: "Northern Territory",
    population: 290_000,
    gdp: 59_100,
    houseDistricts: 2,
    stateSenateSeats: 2,
    region: "North",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "extraction", secondary: "defense" },
  },
];

export default auRegions2027;
