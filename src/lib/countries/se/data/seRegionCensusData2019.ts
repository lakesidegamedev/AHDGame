import type { SERegionLayer1 } from "@/lib/seeds/se/seRegionCensusData";

/**
 * Sweden region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * profile with adult age bands shifted younger to approximate 2019. Other dimensions
 * are gameplay projections, not a published 2019 census. Each dimension sums to 100.
 */
export const seRegionCensusData2019: Record<string, SERegionLayer1> = {
  SE_STH: {
    ethnicity: { swedish: 71, immigrant: 24, other: 5 },
    age: { young: 23, mid: 31, mature: 27, senior: 19 },
    education: { primary_or_below: 12, secondary: 32, vocational: 18, university: 38 },
    income: { low: 14, middle: 52, high: 34 },
    urbanization: { urban: 91, suburban: 7, rural: 2 },
  },
  SE_GOT: {
    ethnicity: { swedish: 75, immigrant: 21, other: 4 },
    age: { young: 23, mid: 30, mature: 27, senior: 20 },
    education: { primary_or_below: 14, secondary: 34, vocational: 20, university: 32 },
    income: { low: 16, middle: 57, high: 27 },
    urbanization: { urban: 82, suburban: 10, rural: 8 },
  },
  SE_SKA: {
    ethnicity: { swedish: 73, immigrant: 22, other: 5 },
    age: { young: 23, mid: 29, mature: 27, senior: 21 },
    education: { primary_or_below: 16, secondary: 34, vocational: 20, university: 30 },
    income: { low: 19, middle: 56, high: 25 },
    urbanization: { urban: 72, suburban: 12, rural: 16 },
  },
  SE_EAS: {
    ethnicity: { swedish: 79, immigrant: 17, other: 4 },
    age: { young: 22, mid: 29, mature: 28, senior: 21 },
    education: { primary_or_below: 16, secondary: 35, vocational: 21, university: 28 },
    income: { low: 18, middle: 59, high: 23 },
    urbanization: { urban: 68, suburban: 12, rural: 20 },
  },
  SE_SML: {
    ethnicity: { swedish: 82, immigrant: 15, other: 3 },
    age: { young: 21, mid: 28, mature: 28, senior: 23 },
    education: { primary_or_below: 18, secondary: 36, vocational: 21, university: 25 },
    income: { low: 19, middle: 61, high: 20 },
    urbanization: { urban: 58, suburban: 12, rural: 30 },
  },
  SE_VML: {
    ethnicity: { swedish: 79, immigrant: 17, other: 4 },
    age: { young: 22, mid: 28, mature: 28, senior: 22 },
    education: { primary_or_below: 18, secondary: 36, vocational: 21, university: 25 },
    income: { low: 20, middle: 61, high: 19 },
    urbanization: { urban: 64, suburban: 12, rural: 24 },
  },
  SE_NOR: {
    ethnicity: { swedish: 86, immigrant: 11, other: 3 },
    age: { young: 21, mid: 28, mature: 28, senior: 23 },
    education: { primary_or_below: 17, secondary: 36, vocational: 21, university: 26 },
    income: { low: 20, middle: 60, high: 20 },
    urbanization: { urban: 56, suburban: 12, rural: 32 },
  },
  SE_UPP: {
    ethnicity: { swedish: 78, immigrant: 18, other: 4 },
    age: { young: 25, mid: 30, mature: 26, senior: 19 },
    education: { primary_or_below: 13, secondary: 32, vocational: 19, university: 36 },
    income: { low: 17, middle: 56, high: 27 },
    urbanization: { urban: 65, suburban: 12, rural: 23 },
  },
};

export default seRegionCensusData2019;
