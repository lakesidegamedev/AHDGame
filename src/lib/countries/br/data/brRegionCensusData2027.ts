import type { BRRegionLayer1 } from "@/lib/countries/br/data/brRegionCensusData";

/**
 * Brazil region census profiles for the 2027-default preset.
 *
 * CONTINUITY CALIBRATION after the IBGE Censo Demografico 2022: carries the
 * 2023 census profile forward with modest ageing, education and urbanization
 * shifts. Every dimension is a percentage summing to 100. Not a published 2027
 * census count.
 */
export const brRegionCensusData2027: Record<string, BRRegionLayer1> = {
  // Norte — youngest region; pardo majority; fastest urbanisation frontier.
  NORTE: {
    ethnicity: { branco: 19, pardo: 69, preto: 7, amarelo: 1, indigena: 4 },
    age: { young: 28, mid: 28, mature: 28, senior: 16 },
    education: { fundamental: 54, medio: 32, superior: 14 },
    income: { low: 49, middle: 40, high: 11 },
    urbanization: { urban: 76, suburban: 13, rural: 11 },
  },
  // Nordeste — still the poorest region; preto share rising; urban services growing.
  NORDESTE: {
    ethnicity: { branco: 23, pardo: 64, preto: 11, amarelo: 1, indigena: 1 },
    age: { young: 28, mid: 28, mature: 28, senior: 16 },
    education: { fundamental: 52, medio: 34, superior: 14 },
    income: { low: 47, middle: 42, high: 11 },
    urbanization: { urban: 77, suburban: 13, rural: 10 },
  },
  // Centro-Oeste — agribusiness powerhouse; near-total urban residence.
  CENTRO_OESTE: {
    ethnicity: { branco: 34, pardo: 55, preto: 9, amarelo: 1, indigena: 1 },
    age: { young: 27, mid: 29, mature: 28, senior: 16 },
    education: { fundamental: 44, medio: 38, superior: 18 },
    income: { low: 34, middle: 47, high: 19 },
    urbanization: { urban: 92, suburban: 5, rural: 3 },
  },
  // Sudeste — São Paulo/Rio/Minas engine; most educated and urban region.
  SUDESTE: {
    ethnicity: { branco: 48, pardo: 38, preto: 12, amarelo: 2, indigena: 0 },
    age: { young: 25, mid: 30, mature: 28, senior: 17 },
    education: { fundamental: 40, medio: 38, superior: 22 },
    income: { low: 30, middle: 46, high: 24 },
    urbanization: { urban: 94, suburban: 4, rural: 2 },
  },
  // Sul — oldest age structure; highest branco share.
  SUL: {
    ethnicity: { branco: 70, pardo: 19, preto: 7, amarelo: 2, indigena: 2 },
    age: { young: 24, mid: 28, mature: 29, senior: 19 },
    education: { fundamental: 42, medio: 38, superior: 20 },
    income: { low: 28, middle: 48, high: 24 },
    urbanization: { urban: 89, suburban: 8, rural: 3 },
  },
};

export default brRegionCensusData2027;
