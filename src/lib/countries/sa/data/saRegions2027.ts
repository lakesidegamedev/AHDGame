import type { State } from "@/lib/db/types/state";

/**
 * Saudi Arabia macro-regions for `2027-default` (continuity calibrations).
 * Prefixed `SA_*` to avoid colliding with any other country's region codes.
 *
 * Totals:
 * - Population: 37,500,000
 * - Nominal GDP: 4,200,000 million SAR (~$1.12T USD at 3.75 SAR/USD)
 * - Majlis al-Shura: 150 seats (unicameral)
 */
export const saRegions2027: State[] = [
  {
    _id: "SA_RIY",
    countryId: "SA",
    regionType: "state",
    name: "Riyadh Region",
    population: 9_800_000,
    gdp: 1_250_000,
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
    gdp: 820_000,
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
    gdp: 1_380_000,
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
    gdp: 410_000,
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
    gdp: 340_000,
    houseDistricts: 22,
    stateSenateSeats: 0,
    region: "North",
    votingSystem: "fptp",
  },
];

export default saRegions2027;
