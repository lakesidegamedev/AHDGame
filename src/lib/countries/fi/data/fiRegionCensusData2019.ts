import type { FIRegionLayer1 } from "@/lib/seeds/fi/fiRegionCensusData";

/**
 * FI region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * authored profile (the nearest modern census shape) with adult age bands shifted
 * younger to approximate 2019. Other dimensions are gameplay projections, not
 * published 2019 census observations. Each dimension sums to 100.
 */
export const fiRegionCensusData2019: Record<string, FIRegionLayer1> = {
  FI_UUS: {
    ethnicity: { finnish: 77, minority: 7, other: 16 },
    age: { young: 18, mid: 29, mature: 28, senior: 25 },
    education: { primary_or_below: 10, secondary: 28, vocational: 23, university: 39 },
    income: { low: 17, middle: 52, high: 31 },
    urbanization: { urban: 88, suburban: 10, rural: 2 },
  },
  FI_SW: {
    ethnicity: { finnish: 87, minority: 6, other: 7 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 16, secondary: 31, vocational: 26, university: 27 },
    income: { low: 23, middle: 56, high: 21 },
    urbanization: { urban: 63, suburban: 16, rural: 21 },
  },
  FI_HAM: {
    ethnicity: { finnish: 93, minority: 2, other: 5 },
    age: { young: 16, mid: 27, mature: 29, senior: 28 },
    education: { primary_or_below: 17, secondary: 32, vocational: 27, university: 24 },
    income: { low: 25, middle: 57, high: 18 },
    urbanization: { urban: 60, suburban: 16, rural: 24 },
  },
  FI_EAS: {
    ethnicity: { finnish: 95, minority: 1, other: 4 },
    age: { young: 13, mid: 24, mature: 29, senior: 34 },
    education: { primary_or_below: 21, secondary: 34, vocational: 27, university: 18 },
    income: { low: 33, middle: 54, high: 13 },
    urbanization: { urban: 48, suburban: 14, rural: 38 },
  },
  FI_OST: {
    ethnicity: { finnish: 90, minority: 7, other: 3 },
    age: { young: 16, mid: 26, mature: 29, senior: 29 },
    education: { primary_or_below: 20, secondary: 33, vocational: 27, university: 20 },
    income: { low: 29, middle: 56, high: 15 },
    urbanization: { urban: 48, suburban: 14, rural: 38 },
  },
  FI_LAP: {
    ethnicity: { finnish: 91, minority: 4, other: 5 },
    age: { young: 14, mid: 25, mature: 28, senior: 33 },
    education: { primary_or_below: 20, secondary: 33, vocational: 27, university: 20 },
    income: { low: 30, middle: 56, high: 14 },
    urbanization: { urban: 47, suburban: 13, rural: 40 },
  },
};

export default fiRegionCensusData2019;
