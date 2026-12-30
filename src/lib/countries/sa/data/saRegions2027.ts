import type { State } from "@/lib/db/types/state";

/**
 * Saudi Arabia macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `SA_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 37,500,000
 * - Nominal GDP: 5,353,834 million SAR ($1.43T at 3.75 SAR/USD; IMF WEO 2027 projection)
 * - Majlis al-Shura: 150 seats (unicameral)
 */
export const saRegions2027: State[] = [
  {
    _id: "SA_RIY",
    countryId: "SA",
    regionType: "state",
    name: "Riyadh Region",
    population: 9_800_000,
    gdp: 1_593_434,
    houseDistricts: 40,
    stateSenateSeats: 0,
    region: "Central",
    votingSystem: "fptp",
  },
  {
    _id: "SA_MEK",
    countryId: "SA",
    regionType: "state",
    name: "Makkah & Western",
    population: 9_200_000,
    gdp: 1_045_300,
    houseDistricts: 36,
    stateSenateSeats: 0,
    region: "West",
    votingSystem: "fptp",
  },
  {
    _id: "SA_EAS",
    countryId: "SA",
    regionType: "state",
    name: "Eastern Province",
    population: 6_400_000,
    gdp: 1_759_100,
    houseDistricts: 28,
    stateSenateSeats: 0,
    region: "East",
    votingSystem: "fptp",
  },
  {
    _id: "SA_MAD",
    countryId: "SA",
    regionType: "state",
    name: "Madinah & Hejaz",
    population: 6_100_000,
    gdp: 522_600,
    houseDistricts: 24,
    stateSenateSeats: 0,
    region: "Northwest",
    votingSystem: "fptp",
  },
  {
    _id: "SA_NOR",
    countryId: "SA",
    regionType: "state",
    name: "Northern Provinces",
    population: 6_000_000,
    gdp: 433_400,
    houseDistricts: 22,
    stateSenateSeats: 0,
    region: "North",
    votingSystem: "fptp",
  },
];

export default saRegions2027;
