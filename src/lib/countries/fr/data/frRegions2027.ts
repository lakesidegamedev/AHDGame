/**
 * France macro-regions for the 2027-default preset.
 *
 * Continuity calibration from INSEE regional population projections and
 * `NATIONAL_FIGURES_2027.FR`:
 * - `population`: sums exactly to `69_265_720` (matching the 2027 budget seed).
 * - `gdp`: regional GDP in EUR millions (sums to `3_146_144`, ~€3.15T).
 * - `houseDistricts`: National Assembly seats (sum = 491, matching `FR_CONFIG`).
 * - `stateSenateSeats`: Senate seats (sum = 305, matching `FR_CONFIG`).
 * - `votingSystem`: `rcv` (two-round runoff approximation).
 */
import type { State } from "@/lib/db/types/state";

export const frRegions2027: State[] = [
  {
    _id: "FR_IDF",
    countryId: "FR",
    regionType: "state",
    name: "Île-de-France",
    population: 12_950_000,
    gdp: 985_000,
    houseDistricts: 93,
    stateSenateSeats: 59,
    region: "Île-de-France",
    votingSystem: "rcv",
  },
  {
    _id: "FR_NOR",
    countryId: "FR",
    regionType: "state",
    name: "North",
    population: 7_100_000,
    gdp: 268_000,
    houseDistricts: 52,
    stateSenateSeats: 32,
    region: "North",
    votingSystem: "rcv",
  },
  {
    _id: "FR_EST",
    countryId: "FR",
    regionType: "state",
    name: "East",
    population: 7_200_000,
    gdp: 285_000,
    houseDistricts: 55,
    stateSenateSeats: 34,
    region: "East",
    votingSystem: "rcv",
  },
  {
    _id: "FR_OUE",
    countryId: "FR",
    regionType: "state",
    name: "West",
    population: 10_900_000,
    gdp: 422_000,
    houseDistricts: 79,
    stateSenateSeats: 49,
    region: "West",
    votingSystem: "rcv",
  },
  {
    _id: "FR_SOU",
    countryId: "FR",
    regionType: "state",
    name: "Southwest",
    population: 8_300_000,
    gdp: 320_000,
    houseDistricts: 59,
    stateSenateSeats: 36,
    region: "Southwest",
    votingSystem: "rcv",
  },
  {
    _id: "FR_ARA",
    countryId: "FR",
    regionType: "state",
    name: "Auvergne-Rhône-Alpes",
    population: 8_650_000,
    gdp: 382_000,
    houseDistricts: 58,
    stateSenateSeats: 36,
    region: "Rhône-Alpes",
    votingSystem: "rcv",
  },
  {
    _id: "FR_MED",
    countryId: "FR",
    regionType: "state",
    name: "Mediterranean",
    population: 8_200_000,
    gdp: 286_000,
    houseDistricts: 53,
    stateSenateSeats: 33,
    region: "Mediterranean",
    votingSystem: "rcv",
  },
  {
    _id: "FR_CEN",
    countryId: "FR",
    regionType: "state",
    name: "Center",
    population: 5_965_720,
    gdp: 198_144,
    houseDistricts: 42,
    stateSenateSeats: 26,
    region: "Center",
    votingSystem: "rcv",
  },
];

export default frRegions2027;
