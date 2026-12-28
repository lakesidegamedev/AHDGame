import type { ITRegionLayer1 } from "./itRegionCensusData";

/**
 * IT region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * authored profile (the nearest modern census shape) with adult age bands shifted
 * younger to approximate 2019. Other dimensions are gameplay projections, not
 * published 2019 census observations. Each dimension sums to 100.
 */
export const itRegionCensusData2019: Record<string, ITRegionLayer1> = {
  IT_NW: {
    ethnicity: { italian: 80, immigrant: 15, other: 5 },
    age: { young: 16, mid: 27, mature: 30, senior: 27 },
    education: { primary_or_below: 20, secondary: 36, vocational: 18, university: 26 },
    income: { low: 16, middle: 56, high: 28 },
    urbanization: { urban: 72, suburban: 18, rural: 10 },
  },
  IT_NE: {
    ethnicity: { italian: 82, immigrant: 14, other: 4 },
    age: { young: 16, mid: 27, mature: 30, senior: 27 },
    education: { primary_or_below: 21, secondary: 37, vocational: 19, university: 23 },
    income: { low: 17, middle: 59, high: 24 },
    urbanization: { urban: 64, suburban: 19, rural: 17 },
  },
  IT_TUS: {
    ethnicity: { italian: 83, immigrant: 13, other: 4 },
    age: { young: 15, mid: 26, mature: 30, senior: 29 },
    education: { primary_or_below: 22, secondary: 37, vocational: 17, university: 24 },
    income: { low: 20, middle: 59, high: 21 },
    urbanization: { urban: 62, suburban: 20, rural: 18 },
  },
  IT_LAZ: {
    ethnicity: { italian: 82, immigrant: 14, other: 4 },
    age: { young: 16, mid: 27, mature: 30, senior: 27 },
    education: { primary_or_below: 18, secondary: 36, vocational: 17, university: 29 },
    income: { low: 19, middle: 56, high: 25 },
    urbanization: { urban: 78, suburban: 15, rural: 7 },
  },
  IT_CAM: {
    ethnicity: { italian: 93, immigrant: 5, other: 2 },
    age: { young: 18, mid: 27, mature: 29, senior: 26 },
    education: { primary_or_below: 32, secondary: 37, vocational: 16, university: 15 },
    income: { low: 38, middle: 52, high: 10 },
    urbanization: { urban: 65, suburban: 18, rural: 17 },
  },
  IT_SUD: {
    ethnicity: { italian: 94, immigrant: 4, other: 2 },
    age: { young: 17, mid: 26, mature: 29, senior: 28 },
    education: { primary_or_below: 34, secondary: 36, vocational: 15, university: 15 },
    income: { low: 40, middle: 51, high: 9 },
    urbanization: { urban: 54, suburban: 18, rural: 28 },
  },
  IT_SIC: {
    ethnicity: { italian: 94, immigrant: 4, other: 2 },
    age: { young: 17, mid: 26, mature: 29, senior: 28 },
    education: { primary_or_below: 35, secondary: 35, vocational: 15, university: 15 },
    income: { low: 42, middle: 50, high: 8 },
    urbanization: { urban: 58, suburban: 16, rural: 26 },
  },
  IT_SAR: {
    ethnicity: { italian: 92, immigrant: 5, other: 3 },
    age: { young: 15, mid: 25, mature: 29, senior: 31 },
    education: { primary_or_below: 33, secondary: 37, vocational: 16, university: 14 },
    income: { low: 39, middle: 52, high: 9 },
    urbanization: { urban: 56, suburban: 17, rural: 27 },
  },
};

export default itRegionCensusData2019;
