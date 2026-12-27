/**
 * Brazil Region Census Profiles, 2027 continuity calibration.
 *
 * Projected from IBGE Censo Demográfico 2022 (`brRegionCensusData2023`) to
 * January 2027: modest aging, rising secondary/university attainment, and
 * continued urbanization. Every dimension sums to 100.
 */

import type { BRRegionLayer1 } from "@/lib/countries/br/data/brRegionCensusData";

export const brRegionCensusData2027: Record<string, BRRegionLayer1> = {
  NORTE: {
    ethnicity: { branco: 19, pardo: 69, preto: 7, amarelo: 1, indigena: 4 },
    age: { young: 26, mid: 28, mature: 29, senior: 17 },
    education: { fundamental: 52, medio: 33, superior: 15 },
    income: { low: 49, middle: 40, high: 11 },
    urbanization: { urban: 76, suburban: 13, rural: 11 },
  },
  NORDESTE: {
    ethnicity: { branco: 24, pardo: 64, preto: 10, amarelo: 1, indigena: 1 },
    age: { young: 26, mid: 28, mature: 29, senior: 17 },
    education: { fundamental: 50, medio: 34, superior: 16 },
    income: { low: 47, middle: 42, high: 11 },
    urbanization: { urban: 77, suburban: 13, rural: 10 },
  },
  CENTRO_OESTE: {
    ethnicity: { branco: 34, pardo: 56, preto: 8, amarelo: 1, indigena: 1 },
    age: { young: 25, mid: 29, mature: 29, senior: 17 },
    education: { fundamental: 42, medio: 38, superior: 20 },
    income: { low: 34, middle: 47, high: 19 },
    urbanization: { urban: 92, suburban: 5, rural: 3 },
  },
  SUDESTE: {
    ethnicity: { branco: 48, pardo: 39, preto: 11, amarelo: 2, indigena: 0 },
    age: { young: 23, mid: 29, mature: 29, senior: 19 },
    education: { fundamental: 38, medio: 38, superior: 24 },
    income: { low: 29, middle: 46, high: 25 },
    urbanization: { urban: 95, suburban: 3, rural: 2 },
  },
  SUL: {
    ethnicity: { branco: 70, pardo: 20, preto: 6, amarelo: 2, indigena: 2 },
    age: { young: 22, mid: 27, mature: 30, senior: 21 },
    education: { fundamental: 40, medio: 38, superior: 22 },
    income: { low: 27, middle: 48, high: 25 },
    urbanization: { urban: 89, suburban: 7, rural: 4 },
  },
};

export default brRegionCensusData2027;
