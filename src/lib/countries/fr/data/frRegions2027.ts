import type { State } from "@/lib/db/types/state";
import { apportionSeats } from "@/lib/seeds/reference/rules/apportionSeats";

/**
 * France macro-regions for 2027-default (continuity calibration keeping 1979
 * ids/adjacency, reconciled to `nationalFigures2027.ts`: 577 AN, 348 Senate).
 */
export const FR_2027_POPULATION_WEIGHTS: Record<string, number> = {
  FR_IDF: 9_900_000,
  FR_NOR: 5_700_000,
  FR_EST: 6_000_000,
  FR_OUE: 8_600_000,
  FR_SOU: 6_400_000,
  FR_ARA: 6_300_000,
  FR_MED: 5_800_000,
  FR_CEN: 4_600_000,
};

const FR_2027_GDP_WEIGHTS: Record<string, number> = {
  FR_IDF: 1_050_000,
  FR_NOR: 230_000,
  FR_EST: 250_000,
  FR_OUE: 380_000,
  FR_SOU: 300_000,
  FR_ARA: 420_000,
  FR_MED: 380_000,
  FR_CEN: 250_000,
};

const FR_2027_POPULATION = apportionSeats(69_265_720, FR_2027_POPULATION_WEIGHTS);
const FR_2027_GDP_M_EUR = apportionSeats(3_146_144, FR_2027_GDP_WEIGHTS);
const FR_2027_HOUSE_SEATS = apportionSeats(577, FR_2027_POPULATION_WEIGHTS);
const FR_2027_SENATE_SEATS = apportionSeats(348, FR_2027_POPULATION_WEIGHTS);

const FR_2027_REGION_META: Record<string, { name: string; region: string }> = {
  FR_IDF: { name: "Île-de-France", region: "Île-de-France" },
  FR_NOR: { name: "North", region: "North" },
  FR_EST: { name: "East", region: "East" },
  FR_OUE: { name: "West", region: "West" },
  FR_SOU: { name: "Southwest", region: "Southwest" },
  FR_ARA: { name: "Auvergne-Rhône-Alpes", region: "Rhône-Alpes" },
  FR_MED: { name: "Mediterranean", region: "Mediterranean" },
  FR_CEN: { name: "Center", region: "Center" },
};

export const frRegions2027: State[] = Object.keys(FR_2027_POPULATION_WEIGHTS).map((regionId) => ({
  _id: regionId,
  countryId: "FR",
  regionType: "state",
  name: FR_2027_REGION_META[regionId]!.name,
  population: FR_2027_POPULATION[regionId]!,
  gdp: FR_2027_GDP_M_EUR[regionId]!,
  houseDistricts: FR_2027_HOUSE_SEATS[regionId]!,
  stateSenateSeats: FR_2027_SENATE_SEATS[regionId]!,
  region: FR_2027_REGION_META[regionId]!.region,
  votingSystem: "rcv",
}));

export default frRegions2027;
