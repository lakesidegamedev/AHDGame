import type { State } from "@/lib/db/types/state";
import { apportionSeats } from "@/lib/seeds/reference/rules/apportionSeats";

/**
 * Brazil's IBGE macro-regions for the 2027-default preset.
 *
 * CONTINUITY CALIBRATION, NOT A FORECAST OR A PUBLISHED 2027 REGIONAL
 * OBSERVATION. Population and nominal GDP are reconciled exactly to the IMF WEO
 * October 2026 2027 projection in `nationalFigures2027.ts` (214,816,659 people;
 * BRL 14,648,262m). The five macro-region shares carry forward the 2022 IBGE
 * census and 2021 regional-accounts distribution, re-scaled to that national
 * anchor.
 *
 * houseDistricts keeps the constitutional Chamber of Deputies allocation
 * (sum = 513; 75/144/42/179/73 by macro-region, agreeing with `brRegions.ts`).
 * stateSenateSeats keeps three senators per state/federal district aggregated
 * to macro-regions (sum = 81: 21/27/12/12/9).
 */
const BR_2027_POPULATION_WEIGHTS: Record<string, number> = {
  NORTE: 18.95,
  NORDESTE: 57.6,
  CENTRO_OESTE: 17.5,
  SUDESTE: 89.9,
  SUL: 31.05,
};

const BR_2027_GDP_WEIGHTS: Record<string, number> = {
  NORTE: 900_000,
  NORDESTE: 1_980_000,
  CENTRO_OESTE: 1_540_000,
  SUDESTE: 7_420_000,
  SUL: 2_460_000,
};

const BR_2027_POPULATION = apportionSeats(214_816_659, BR_2027_POPULATION_WEIGHTS);
const BR_2027_GDP_M_BRL = apportionSeats(14_648_262, BR_2027_GDP_WEIGHTS);

const BR_2027_SENATE_SEATS: Record<string, number> = {
  NORTE: 21,
  NORDESTE: 27,
  CENTRO_OESTE: 12,
  SUDESTE: 12,
  SUL: 9,
};

const BR_2027_HOUSE_SEATS: Record<string, number> = {
  NORTE: 75,
  NORDESTE: 144,
  CENTRO_OESTE: 42,
  SUDESTE: 179,
  SUL: 73,
};

const BR_2027_META: Record<string, { name: string; region: string }> = {
  NORTE: { name: "Norte", region: "Norte" },
  NORDESTE: { name: "Nordeste", region: "Nordeste" },
  CENTRO_OESTE: { name: "Centro-Oeste", region: "Centro-Oeste" },
  SUDESTE: { name: "Sudeste", region: "Sudeste" },
  SUL: { name: "Sul", region: "Sul" },
};

export const brRegions2027: State[] = Object.keys(BR_2027_POPULATION_WEIGHTS).map((regionId) => ({
  _id: regionId,
  countryId: "BR",
  regionType: "state",
  name: BR_2027_META[regionId]!.name,
  population: BR_2027_POPULATION[regionId]!,
  gdp: BR_2027_GDP_M_BRL[regionId]!,
  houseDistricts: BR_2027_HOUSE_SEATS[regionId]!,
  stateSenateSeats: BR_2027_SENATE_SEATS[regionId]!,
  region: BR_2027_META[regionId]!.region,
  votingSystem: "fptp",
}));

export default brRegions2027;
