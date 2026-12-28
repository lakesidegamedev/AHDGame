/**
 * BG region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * authored profile (the nearest modern census shape) with adult age bands shifted
 * younger to approximate 2019. Other dimensions are gameplay projections, not
 * published 2019 census observations. Each dimension sums to 100.
 */
export const bgRegionCensusData2019 = {
  BG_SOF: {
    ethnicity: { bulgarian: 90, turkish: 2, other: 8 },
    age: { young: 15, mid: 27, mature: 29, senior: 29 },
    education: { primary_or_below: 10, secondary: 29, vocational: 21, university: 40 },
    income: { low: 20, middle: 53, high: 27 },
    urbanization: { urban: 80, suburban: 12, rural: 8 },
  },
  BG_NOR: {
    ethnicity: { bulgarian: 85, turkish: 5.5, other: 9.5 },
    age: { young: 13, mid: 25, mature: 29, senior: 33 },
    education: { primary_or_below: 23.5, secondary: 35, vocational: 23, university: 18.5 },
    income: { low: 41, middle: 49.5, high: 9.5 },
    urbanization: { urban: 51, suburban: 13, rural: 36 },
  },
  BG_COA: {
    ethnicity: { bulgarian: 80, turkish: 12, other: 8 },
    age: { young: 13, mid: 25, mature: 29, senior: 33 },
    education: { primary_or_below: 21, secondary: 35, vocational: 23, university: 21 },
    income: { low: 38, middle: 51, high: 11 },
    urbanization: { urban: 61, suburban: 14, rural: 25 },
  },
  BG_THR: {
    ethnicity: { bulgarian: 84, turkish: 6, other: 10 },
    age: { young: 14, mid: 26, mature: 29, senior: 31 },
    education: { primary_or_below: 24, secondary: 35, vocational: 22, university: 19 },
    income: { low: 39, middle: 50, high: 11 },
    urbanization: { urban: 62, suburban: 14, rural: 24 },
  },
  BG_SW: {
    ethnicity: { bulgarian: 82, turkish: 9, other: 9 },
    age: { young: 14, mid: 26, mature: 29, senior: 31 },
    education: { primary_or_below: 20, secondary: 34, vocational: 22, university: 24 },
    income: { low: 34, middle: 52, high: 14 },
    urbanization: { urban: 58, suburban: 14, rural: 28 },
  },
};

export default bgRegionCensusData2019;
