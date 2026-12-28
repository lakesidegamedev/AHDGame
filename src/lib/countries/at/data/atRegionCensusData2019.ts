import type { ATRegionLayer1 } from "@/lib/seeds/at/atRegionCensusData";

/**
 * AT region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * authored profile (the nearest modern census shape) with adult age bands shifted
 * younger to approximate 2019. Other dimensions are gameplay projections, not
 * published 2019 census observations. Each dimension sums to 100.
 */
export const atRegionCensusData2019: Record<string, ATRegionLayer1> = {
  AT_VIE: {
    ethnicity: { austrian: 74, minority: 4, other: 22 },
    age: { young: 17, mid: 29, mature: 28, senior: 26 },
    education: { primary_or_below: 14, secondary: 28, vocational: 23, university: 35 },
    income: { low: 20, middle: 55, high: 25 },
    urbanization: { urban: 96, suburban: 3, rural: 1 },
  },
  AT_NOE: {
    ethnicity: { austrian: 88, minority: 3, other: 9 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 16, secondary: 33, vocational: 29, university: 22 },
    income: { low: 22, middle: 59, high: 19 },
    urbanization: { urban: 32, suburban: 26, rural: 42 },
  },
  AT_OOE: {
    ethnicity: { austrian: 88, minority: 2, other: 10 },
    age: { young: 17, mid: 27, mature: 29, senior: 27 },
    education: { primary_or_below: 16, secondary: 33, vocational: 29, university: 22 },
    income: { low: 21, middle: 59, high: 20 },
    urbanization: { urban: 43, suburban: 21, rural: 36 },
  },
  AT_STK: {
    ethnicity: { austrian: 88, minority: 4, other: 8 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 17, secondary: 33, vocational: 28, university: 22 },
    income: { low: 24, middle: 58, high: 18 },
    urbanization: { urban: 41, suburban: 19, rural: 40 },
  },
  AT_TYR: {
    ethnicity: { austrian: 84, minority: 3, other: 13 },
    age: { young: 17, mid: 28, mature: 29, senior: 26 },
    education: { primary_or_below: 15, secondary: 32, vocational: 28, university: 25 },
    income: { low: 19, middle: 58, high: 23 },
    urbanization: { urban: 40, suburban: 19, rural: 41 },
  },
};

export default atRegionCensusData2019;
