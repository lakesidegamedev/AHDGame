import type { State } from "@/lib/db/types/state";

/**
 * South Korea macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `KR_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 51,500,000
 * - Nominal GDP: 2,620,000,000 million KRW (~$1.90T USD at 1,380 KRW/USD)
 * - National Assembly: 300 seats (unicameral)
 */
export const krRegions2027: State[] = [
  {
    _id: "KR_SEO",
    countryId: "KR",
    regionType: "state",
    name: "Seoul Capital Area",
    population: 12_400_000,
    gdp: 760_000_000,
    houseDistricts: 74,
    stateSenateSeats: 0,
    region: "Capital",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "financial", secondary: "media" },
  },
  {
    _id: "KR_GYE",
    countryId: "KR",
    regionType: "state",
    name: "Gyeonggi",
    population: 13_700_000,
    gdp: 680_000_000,
    houseDistricts: 78,
    stateSenateSeats: 0,
    region: "Capital",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "technology", secondary: "manufacturing" },
  },
  {
    _id: "KR_BUS",
    countryId: "KR",
    regionType: "state",
    name: "Yeongnam",
    population: 12_400_000,
    gdp: 560_000_000,
    houseDistricts: 72,
    stateSenateSeats: 0,
    region: "Southeast",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "manufacturing", secondary: "logistics" },
  },
  {
    _id: "KR_JEO",
    countryId: "KR",
    regionType: "state",
    name: "Honam & Jeju",
    population: 5_600_000,
    gdp: 240_000_000,
    houseDistricts: 34,
    stateSenateSeats: 0,
    region: "Southwest",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "energy", secondary: "agriculture" },
  },
  {
    _id: "KR_CHU",
    countryId: "KR",
    regionType: "state",
    name: "Chungcheong",
    population: 5_800_000,
    gdp: 300_000_000,
    houseDistricts: 32,
    stateSenateSeats: 0,
    region: "Central",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "chemical_industries", secondary: "technology" },
  },
  {
    _id: "KR_GAN",
    countryId: "KR",
    regionType: "state",
    name: "Gangwon",
    population: 1_600_000,
    gdp: 80_000_000,
    houseDistricts: 10,
    stateSenateSeats: 0,
    region: "Northeast",
    votingSystem: "fptp",
    sectorSpecializations: { primary: "defense", secondary: "healthcare" },
  },
];

export default krRegions2027;
