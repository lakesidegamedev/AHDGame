import type { State } from "@/lib/db/types/state";

/**
 * Italy regions, 1953-era values (First Republic / Christian Democracy).
 *
 * SEED INDEPENDENCE: DO NOT DERIVE FROM ANOTHER ERA.
 * Values authored for 1953 directly: pop ~47.5M (1951 census), GDP ~₤10.6T
 * ($17B at the 625 ITL/USD Bretton Woods rate).
 *
 * - `population`: 1951 census estimates.
 * - `gdp`: regional GDP in millions of lire.
 * - `houseDistricts`: Chamber of Deputies seats (1953; sum = 590, the Camera
 *   size in force 1948-1963 before the 630-seat reform).
 * - `stateSenateSeats`: Senate of the Republic seats.
 * - `votingSystem`: rcv (proportional/two-round approximation).
 */
export const itRegions1953: State[] = [
  {
    _id: "IT_NW",
    countryId: "IT",
    regionType: "state",
    name: "Northwest",
    population: 11_500_000,
    gdp: 3_505_625,
    houseDistricts: 167,
    stateSenateSeats: 79,
    region: "North",
    votingSystem: "rcv",
  },
  {
    _id: "IT_NE",
    countryId: "IT",
    regionType: "state",
    name: "Northeast",
    population: 8_500_000,
    gdp: 2_190_625,
    houseDistricts: 104,
    stateSenateSeats: 49,
    region: "North",
    votingSystem: "rcv",
  },
  {
    _id: "IT_TUS",
    countryId: "IT",
    regionType: "state",
    name: "Central Italy",
    population: 6_200_000,
    gdp: 1_423_750,
    houseDistricts: 76,
    stateSenateSeats: 36,
    region: "Center",
    votingSystem: "rcv",
  },
  {
    _id: "IT_LAZ",
    countryId: "IT",
    regionType: "state",
    name: "Lazio",
    population: 4_000_000,
    gdp: 1_205_000,
    houseDistricts: 50,
    stateSenateSeats: 24,
    region: "Center",
    votingSystem: "rcv",
  },
  {
    _id: "IT_CAM",
    countryId: "IT",
    regionType: "state",
    name: "Campania",
    population: 5_000_000,
    gdp: 766_875,
    houseDistricts: 58,
    stateSenateSeats: 28,
    region: "South",
    votingSystem: "rcv",
  },
  {
    _id: "IT_SUD",
    countryId: "IT",
    regionType: "state",
    name: "Southern Italy",
    population: 5_800_000,
    gdp: 766_875,
    houseDistricts: 67,
    stateSenateSeats: 32,
    region: "South",
    votingSystem: "rcv",
  },
  {
    _id: "IT_SIC",
    countryId: "IT",
    regionType: "state",
    name: "Sicily",
    population: 4_500_000,
    gdp: 602_500,
    houseDistricts: 53,
    stateSenateSeats: 25,
    region: "Islands",
    votingSystem: "rcv",
  },
  {
    _id: "IT_SAR",
    countryId: "IT",
    regionType: "state",
    name: "Sardinia",
    population: 1_300_000,
    gdp: 164_375,
    houseDistricts: 15,
    stateSenateSeats: 7,
    region: "Islands",
    votingSystem: "rcv",
  },
];

export default itRegions1953;
