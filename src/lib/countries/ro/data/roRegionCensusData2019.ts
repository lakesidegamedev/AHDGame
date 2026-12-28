/**
 * RO region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * authored profile (the nearest modern census shape) with adult age bands shifted
 * younger to approximate 2019. Other dimensions are gameplay projections, not
 * published 2019 census observations. Each dimension sums to 100.
 */
export const roRegionCensusData2019 = {
  RO_BUC: {
    ethnicity: { romanian: 88, hungarian: 1, other: 11 },
    age: { young: 17, mid: 28, mature: 30, senior: 25 },
    education: { primary_or_below: 8, secondary: 30, vocational: 18, university: 44 },
    income: { low: 14, middle: 50, high: 36 },
    urbanization: { urban: 92, suburban: 6, rural: 2 },
  },
  RO_MUN: {
    ethnicity: { romanian: 92, hungarian: 1, other: 7 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 18, secondary: 34, vocational: 22, university: 26 },
    income: { low: 28, middle: 54, high: 18 },
    urbanization: { urban: 46, suburban: 13, rural: 41 },
  },
  RO_OLT: {
    ethnicity: { romanian: 94, hungarian: 1, other: 5 },
    age: { young: 15, mid: 26, mature: 29, senior: 30 },
    education: { primary_or_below: 22, secondary: 35, vocational: 22, university: 21 },
    income: { low: 34, middle: 52, high: 14 },
    urbanization: { urban: 43, suburban: 12, rural: 45 },
  },
  RO_TRA: {
    ethnicity: { romanian: 76, hungarian: 18, other: 6 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 14, secondary: 33, vocational: 23, university: 30 },
    income: { low: 22, middle: 55, high: 23 },
    urbanization: { urban: 58, suburban: 14, rural: 28 },
  },
  RO_VST: {
    ethnicity: { romanian: 84, hungarian: 7, other: 9 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 16, secondary: 34, vocational: 23, university: 27 },
    income: { low: 24, middle: 55, high: 21 },
    urbanization: { urban: 58, suburban: 14, rural: 28 },
  },
  RO_MOL: {
    ethnicity: { romanian: 94, hungarian: 1, other: 5 },
    age: { young: 16, mid: 26, mature: 29, senior: 29 },
    education: { primary_or_below: 22, secondary: 34, vocational: 21, university: 23 },
    income: { low: 33, middle: 52, high: 15 },
    urbanization: { urban: 42, suburban: 12, rural: 46 },
  },
  RO_DOB: {
    ethnicity: { romanian: 85, hungarian: 1, other: 14 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 20, secondary: 34, vocational: 22, university: 24 },
    income: { low: 30, middle: 53, high: 17 },
    urbanization: { urban: 55, suburban: 13, rural: 32 },
  },
};

export default roRegionCensusData2019;
