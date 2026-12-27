/**
 * France Region Census Profiles, 2027 continuity calibration.
 *
 * Calibrated from INSEE demographic, education, and urbanization trends as a
 * modern Fifth Republic opening profile (distinct from the 1953 and 1979 eras).
 * Every dimension sums to 100.
 */

import type { FRRegionLayer1 } from "@/lib/countries/fr/data/frRegionCensusData";

export const frRegionCensusData2027: Record<string, FRRegionLayer1> = {
  FR_IDF: {
    ethnicity: { french: 72, european_immigrant: 8, north_african: 13, other: 7 },
    age: { young: 22, mid: 32, mature: 27, senior: 19 },
    education: { primary_or_below: 12, secondary: 26, vocational: 18, university: 44 },
    income: { low: 18, middle: 48, high: 34 },
    urbanization: { urban: 94, suburban: 5, rural: 1 },
  },
  FR_NOR: {
    ethnicity: { french: 84, european_immigrant: 5, north_african: 8, other: 3 },
    age: { young: 20, mid: 27, mature: 29, senior: 24 },
    education: { primary_or_below: 20, secondary: 32, vocational: 24, university: 24 },
    income: { low: 29, middle: 53, high: 18 },
    urbanization: { urban: 72, suburban: 17, rural: 11 },
  },
  FR_EST: {
    ethnicity: { french: 85, european_immigrant: 6, north_african: 6, other: 3 },
    age: { young: 19, mid: 27, mature: 29, senior: 25 },
    education: { primary_or_below: 18, secondary: 31, vocational: 25, university: 26 },
    income: { low: 23, middle: 55, high: 22 },
    urbanization: { urban: 73, suburban: 18, rural: 9 },
  },
  FR_OUE: {
    ethnicity: { french: 92, european_immigrant: 3, north_african: 3, other: 2 },
    age: { young: 19, mid: 25, mature: 28, senior: 28 },
    education: { primary_or_below: 18, secondary: 31, vocational: 22, university: 29 },
    income: { low: 22, middle: 56, high: 22 },
    urbanization: { urban: 60, suburban: 22, rural: 18 },
  },
  FR_SOU: {
    ethnicity: { french: 87, european_immigrant: 6, north_african: 4, other: 3 },
    age: { young: 18, mid: 25, mature: 29, senior: 28 },
    education: { primary_or_below: 17, secondary: 29, vocational: 22, university: 32 },
    income: { low: 23, middle: 54, high: 23 },
    urbanization: { urban: 64, suburban: 21, rural: 15 },
  },
  FR_ARA: {
    ethnicity: { french: 81, european_immigrant: 7, north_african: 8, other: 4 },
    age: { young: 20, mid: 28, mature: 28, senior: 24 },
    education: { primary_or_below: 16, secondary: 29, vocational: 22, university: 33 },
    income: { low: 20, middle: 54, high: 26 },
    urbanization: { urban: 72, suburban: 19, rural: 9 },
  },
  FR_MED: {
    ethnicity: { french: 72, european_immigrant: 8, north_african: 15, other: 5 },
    age: { young: 18, mid: 25, mature: 28, senior: 29 },
    education: { primary_or_below: 19, secondary: 30, vocational: 21, university: 30 },
    income: { low: 27, middle: 50, high: 23 },
    urbanization: { urban: 78, suburban: 15, rural: 7 },
  },
  FR_CEN: {
    ethnicity: { french: 89, european_immigrant: 4, north_african: 4, other: 3 },
    age: { young: 17, mid: 24, mature: 29, senior: 30 },
    education: { primary_or_below: 21, secondary: 32, vocational: 23, university: 24 },
    income: { low: 24, middle: 56, high: 20 },
    urbanization: { urban: 58, suburban: 22, rural: 20 },
  },
};

export default frRegionCensusData2027;
