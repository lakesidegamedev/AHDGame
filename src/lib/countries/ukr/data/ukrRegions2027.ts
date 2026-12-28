import type { State } from "@/lib/db/types/state";

/**
 * Independent Ukraine macro-regions for 2027-default (wartime continuity
 * calibration: 37.5M pop, 8.3T UAH GDP, 450 Rada seats; keeps `uaRegions` ids).
 */
const UKR_2027_POPULATION: Record<string, number> = {
  UKR_KYI: 8_200_000,
  UKR_WES: 8_400_000,
  UKR_POD: 3_100_000,
  UKR_DON: 4_800_000,
  UKR_DNI: 8_200_000,
  UKR_SOU: 4_800_000,
};

const UKR_2027_GDP_MUAH: Record<string, number> = {
  UKR_KYI: 2_650_000,
  UKR_WES: 1_520_000,
  UKR_POD: 540_000,
  UKR_DON: 710_000,
  UKR_DNI: 1_900_000,
  UKR_SOU: 980_000,
};

const UKR_2027_META: Record<string, { name: string; region: string }> = {
  UKR_KYI: { name: "Kyiv and the North", region: "Kyiv" },
  UKR_WES: { name: "Western Ukraine", region: "West" },
  UKR_POD: { name: "Podolia and Center", region: "Podolia" },
  UKR_DON: { name: "Donbas and Kharkivshchyna", region: "Donbas" },
  UKR_DNI: { name: "Dnipro Industrial Belt", region: "Dnipro" },
  UKR_SOU: { name: "Black Sea South", region: "South" },
};

/**
 * 450 seats shared by population. Written out because client pages import this
 * table and must not pull in the apportionment code; a test holds the two equal.
 */
const radaSeats: Record<string, number> = {
  UKR_KYI: 98,
  UKR_WES: 101,
  UKR_POD: 37,
  UKR_DON: 58,
  UKR_DNI: 98,
  UKR_SOU: 58,
};

export const ukrRegions2027: State[] = Object.keys(UKR_2027_POPULATION).map((id) => ({
  _id: id,
  countryId: "UKR",
  regionType: "state",
  name: UKR_2027_META[id].name,
  population: UKR_2027_POPULATION[id],
  gdp: UKR_2027_GDP_MUAH[id],
  houseDistricts: radaSeats[id],
  stateSenateSeats: 0,
  region: UKR_2027_META[id].region,
  votingSystem: "fptp",
}));

export default ukrRegions2027;
