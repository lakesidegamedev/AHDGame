/**
 * PL region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * authored profile (the nearest modern census shape) with adult age bands shifted
 * younger to approximate 2019. Other dimensions are gameplay projections, not
 * published 2019 census observations. Each dimension sums to 100.
 */
export const plRegionCensusData2019 = {
  PL_MAZ: {
    ethnicity: { polish: 98, minority: 1, other: 1 },
    age: { young: 23, mid: 29, mature: 28, senior: 20 },
    education: { primary_or_below: 10, secondary: 30, vocational: 20, university: 40 },
    income: { low: 12, middle: 50, high: 38 },
    urbanization: { urban: 78, suburban: 12, rural: 10 },
  },
  PL_LOD: {
    ethnicity: { polish: 98, minority: 1, other: 1 },
    age: { young: 22, mid: 28, mature: 28, senior: 22 },
    education: { primary_or_below: 15, secondary: 33, vocational: 25, university: 27 },
    income: { low: 22, middle: 56, high: 22 },
    urbanization: { urban: 64, suburban: 13, rural: 23 },
  },
  PL_MAL: {
    ethnicity: { polish: 98, minority: 1, other: 1 },
    age: { young: 24, mid: 29, mature: 28, senior: 19 },
    education: { primary_or_below: 11, secondary: 30, vocational: 22, university: 37 },
    income: { low: 15, middle: 53, high: 32 },
    urbanization: { urban: 66, suburban: 14, rural: 20 },
  },
  PL_SLK: {
    ethnicity: { polish: 86, minority: 12, other: 2 },
    age: { young: 21, mid: 28, mature: 29, senior: 22 },
    education: { primary_or_below: 14, secondary: 31, vocational: 31, university: 24 },
    income: { low: 20, middle: 58, high: 22 },
    urbanization: { urban: 75, suburban: 13, rural: 12 },
  },
  PL_DSL: {
    ethnicity: { polish: 96, minority: 2, other: 2 },
    age: { young: 24, mid: 29, mature: 28, senior: 19 },
    education: { primary_or_below: 12, secondary: 31, vocational: 24, university: 33 },
    income: { low: 17, middle: 54, high: 29 },
    urbanization: { urban: 68, suburban: 14, rural: 18 },
  },
  PL_WLK: {
    ethnicity: { polish: 98, minority: 1, other: 1 },
    age: { young: 23, mid: 29, mature: 28, senior: 20 },
    education: { primary_or_below: 16, secondary: 33, vocational: 25, university: 26 },
    income: { low: 21, middle: 56, high: 23 },
    urbanization: { urban: 58, suburban: 15, rural: 27 },
  },
  PL_POM: {
    ethnicity: { polish: 97, minority: 2, other: 1 },
    age: { young: 23, mid: 29, mature: 28, senior: 20 },
    education: { primary_or_below: 15, secondary: 32, vocational: 25, university: 28 },
    income: { low: 21, middle: 56, high: 23 },
    urbanization: { urban: 65, suburban: 14, rural: 21 },
  },
  PL_EAS: {
    ethnicity: { polish: 97, minority: 2, other: 1 },
    age: { young: 21, mid: 27, mature: 28, senior: 24 },
    education: { primary_or_below: 22, secondary: 34, vocational: 24, university: 20 },
    income: { low: 33, middle: 54, high: 13 },
    urbanization: { urban: 48, suburban: 14, rural: 38 },
  },
};

export default plRegionCensusData2019;
