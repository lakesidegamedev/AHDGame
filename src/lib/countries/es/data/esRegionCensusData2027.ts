import type { ESRegionLayer1 } from "@/lib/seeds/es/esRegionCensusData";

/**
 * Spain region census profiles for the 2027-default preset.
 *
 * Continuity calibration from INE Padron 2024-26: an ageing but urban and
 * increasingly foreign-born population, with Madrid/Catalonia/Valencia much
 * more diverse and educated than the interior and south. `regional` tracks
 * the strength of Catalan/Basque/Galician territorial identity. Each
 * dimension sums to 100. Gameplay projections.
 */
export const esRegionCensusData2027: Record<string, ESRegionLayer1> = {
  ES_MAD: {
    ethnicity: { spanish: 79, regional: 4, other: 17 },
    age: { young: 15, mid: 26, mature: 28, senior: 31 },
    education: { primary_or_below: 14, secondary: 32, vocational: 20, university: 34 },
    income: { low: 20, middle: 52, high: 28 },
    urbanization: { urban: 91, suburban: 7, rural: 2 },
  },
  ES_CAT: {
    ethnicity: { spanish: 48, regional: 34, other: 18 },
    age: { young: 14, mid: 26, mature: 28, senior: 32 },
    education: { primary_or_below: 18, secondary: 31, vocational: 20, university: 31 },
    income: { low: 22, middle: 53, high: 25 },
    urbanization: { urban: 82, suburban: 11, rural: 7 },
  },
  ES_AND: {
    ethnicity: { spanish: 88, regional: 4, other: 8 },
    age: { young: 16, mid: 25, mature: 28, senior: 31 },
    education: { primary_or_below: 28, secondary: 34, vocational: 20, university: 18 },
    income: { low: 37, middle: 51, high: 12 },
    urbanization: { urban: 64, suburban: 14, rural: 22 },
  },
  ES_VAL: {
    ethnicity: { spanish: 68, regional: 14, other: 18 },
    age: { young: 15, mid: 26, mature: 28, senior: 31 },
    education: { primary_or_below: 23, secondary: 33, vocational: 20, university: 24 },
    income: { low: 30, middle: 53, high: 17 },
    urbanization: { urban: 72, suburban: 14, rural: 14 },
  },
  ES_PVB: {
    ethnicity: { spanish: 55, regional: 31, other: 14 },
    age: { young: 14, mid: 25, mature: 28, senior: 33 },
    education: { primary_or_below: 18, secondary: 32, vocational: 24, university: 26 },
    income: { low: 22, middle: 54, high: 24 },
    urbanization: { urban: 79, suburban: 12, rural: 9 },
  },
  ES_GAL: {
    ethnicity: { spanish: 67, regional: 25, other: 8 },
    age: { young: 12, mid: 23, mature: 28, senior: 37 },
    education: { primary_or_below: 24, secondary: 33, vocational: 21, university: 22 },
    income: { low: 31, middle: 54, high: 15 },
    urbanization: { urban: 52, suburban: 14, rural: 34 },
  },
  ES_NOR: {
    ethnicity: { spanish: 86, regional: 6, other: 8 },
    age: { young: 13, mid: 24, mature: 28, senior: 35 },
    education: { primary_or_below: 20, secondary: 33, vocational: 22, university: 25 },
    income: { low: 24, middle: 55, high: 21 },
    urbanization: { urban: 68, suburban: 14, rural: 18 },
  },
  ES_CEN: {
    ethnicity: { spanish: 85, regional: 4, other: 11 },
    age: { young: 13, mid: 24, mature: 28, senior: 35 },
    education: { primary_or_below: 25, secondary: 34, vocational: 21, university: 20 },
    income: { low: 31, middle: 53, high: 16 },
    urbanization: { urban: 60, suburban: 14, rural: 26 },
  },
};

export default esRegionCensusData2027;
