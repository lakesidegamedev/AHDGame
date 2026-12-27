import type { State } from "@/lib/db/types/state";
import { apportionSeats } from "@/lib/seeds/reference/rules/apportionSeats";

/**
 * France regions for the 2027-default preset.
 *
 * CONTINUITY CALIBRATION, NOT A FORECAST OR A PUBLISHED 2027 REGIONAL
 * ACCOUNT. The eight game macro-regions keep their 1979 ids and adjacency so
 * the Layer-1 census/geography keys resolve. National population and nominal
 * GDP are reconciled exactly to the IMF WEO October 2026 2027 projection in
 * `nationalFigures2027.ts` (69,265,720 people; EUR 3,146,144m). The regional
 * split carries forward the 1979 macro-region shares (INSEE population order
 * and regional GDP weights), re-scaled to that national anchor. These are
 * gameplay projections, not observed 2027 regional outturns.
 *
 * houseDistricts = National Assembly seats apportioned by population, largest
 * remainder (sum = 577, the post-1986 constitutional chamber).
 * stateSenateSeats = Senate seats apportioned the same way (sum = 348, the
 * modern constitutional Senate). The real Sénat uses departmental colleges and
 * staggered series; this macro-region projection is a simplification.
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
