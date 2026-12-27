import type { FRRegionLayer1 } from "@/lib/countries/fr/data/frRegionCensusData";

/**
 * France region census profiles for the 2027-default preset.
 *
 * CONTINUITY CALIBRATION: projected from the ~1979 profiles by carrying forward
 * long-run metropolitan trends (ageing, higher university attainment, a larger
 * European-immigrant and North-African share in IDF/ARA/MED) while keeping each
 * dimension a percentage that sums to 100. These are game projections, not a
 * published 2027 census.
 */
export const frRegionCensusData2027: Record<string, FRRegionLayer1> = {
  FR_IDF: {
    ethnicity: { french: 68, european_immigrant: 12, north_african: 15, other: 5 },
    age: { young: 30, mid: 29, mature: 25, senior: 16 },
    education: { primary_or_below: 18, secondary: 38, vocational: 17, university: 27 },
    income: { low: 22, middle: 50, high: 28 },
    urbanization: { urban: 95, suburban: 4, rural: 1 },
  },
  FR_NOR: {
    ethnicity: { french: 82, european_immigrant: 8, north_african: 8, other: 2 },
    age: { young: 31, mid: 28, mature: 24, senior: 17 },
    education: { primary_or_below: 30, secondary: 38, vocational: 20, university: 12 },
    income: { low: 33, middle: 52, high: 15 },
    urbanization: { urban: 74, suburban: 12, rural: 14 },
  },
  FR_EST: {
    ethnicity: { french: 80, european_immigrant: 10, north_african: 8, other: 2 },
    age: { young: 29, mid: 28, mature: 24, senior: 19 },
    education: { primary_or_below: 28, secondary: 38, vocational: 21, university: 13 },
    income: { low: 29, middle: 53, high: 18 },
    urbanization: { urban: 70, suburban: 12, rural: 18 },
  },
  FR_OUE: {
    ethnicity: { french: 88, european_immigrant: 6, north_african: 4, other: 2 },
    age: { young: 27, mid: 27, mature: 25, senior: 21 },
    education: { primary_or_below: 34, secondary: 36, vocational: 18, university: 12 },
    income: { low: 30, middle: 54, high: 16 },
    urbanization: { urban: 64, suburban: 12, rural: 24 },
  },
  FR_SOU: {
    ethnicity: { french: 83, european_immigrant: 8, north_african: 6, other: 3 },
    age: { young: 26, mid: 27, mature: 25, senior: 22 },
    education: { primary_or_below: 32, secondary: 36, vocational: 18, university: 14 },
    income: { low: 31, middle: 53, high: 16 },
    urbanization: { urban: 66, suburban: 12, rural: 22 },
  },
  FR_ARA: {
    ethnicity: { french: 80, european_immigrant: 10, north_african: 8, other: 2 },
    age: { young: 29, mid: 28, mature: 24, senior: 19 },
    education: { primary_or_below: 26, secondary: 37, vocational: 19, university: 18 },
    income: { low: 26, middle: 53, high: 21 },
    urbanization: { urban: 75, suburban: 11, rural: 14 },
  },
  FR_MED: {
    ethnicity: { french: 75, european_immigrant: 12, north_african: 11, other: 2 },
    age: { young: 27, mid: 27, mature: 24, senior: 22 },
    education: { primary_or_below: 28, secondary: 36, vocational: 19, university: 17 },
    income: { low: 30, middle: 52, high: 18 },
    urbanization: { urban: 78, suburban: 11, rural: 11 },
  },
  FR_CEN: {
    ethnicity: { french: 88, european_immigrant: 7, north_african: 4, other: 1 },
    age: { young: 25, mid: 27, mature: 25, senior: 23 },
    education: { primary_or_below: 34, secondary: 36, vocational: 17, university: 13 },
    income: { low: 30, middle: 55, high: 15 },
    urbanization: { urban: 60, suburban: 13, rural: 27 },
  },
};

export default frRegionCensusData2027;
