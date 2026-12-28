import type { GRRegionLayer1 } from "@/lib/seeds/gr/grRegionCensusData";

/**
 * GR region census profiles for the 2019-default preset.
 *
 * Authored 2019 continuity projection: regional structure follows the 2027-default
 * authored profile (the nearest modern census shape) with adult age bands shifted
 * younger to approximate 2019. Other dimensions are gameplay projections, not
 * published 2019 census observations. Each dimension sums to 100.
 */
export const grRegionCensusData2019: Record<string, GRRegionLayer1> = {
  GR_ATT: {
    ethnicity: { greek: 87, minority: 3, other: 10 },
    age: { young: 14, mid: 27, mature: 29, senior: 30 },
    education: { primary_or_below: 14, secondary: 31, vocational: 20, university: 35 },
    income: { low: 24, middle: 55, high: 21 },
    urbanization: { urban: 91, suburban: 7, rural: 2 },
  },
  GR_MAC: {
    ethnicity: { greek: 88, minority: 6, other: 6 },
    age: { young: 14, mid: 26, mature: 29, senior: 31 },
    education: { primary_or_below: 21, secondary: 33, vocational: 21, university: 25 },
    income: { low: 31, middle: 55, high: 14 },
    urbanization: { urban: 58, suburban: 13, rural: 29 },
  },
  GR_THE: {
    ethnicity: { greek: 92, minority: 2, other: 6 },
    age: { young: 14, mid: 26, mature: 29, senior: 31 },
    education: { primary_or_below: 25, secondary: 34, vocational: 21, university: 20 },
    income: { low: 34, middle: 54, high: 12 },
    urbanization: { urban: 50, suburban: 13, rural: 37 },
  },
  GR_EPC: {
    ethnicity: { greek: 92, minority: 2, other: 6 },
    age: { young: 12, mid: 25, mature: 29, senior: 34 },
    education: { primary_or_below: 27, secondary: 34, vocational: 21, university: 18 },
    income: { low: 38, middle: 52, high: 10 },
    urbanization: { urban: 44, suburban: 12, rural: 44 },
  },
  GR_PEL: {
    ethnicity: { greek: 93, minority: 1, other: 6 },
    age: { young: 12, mid: 25, mature: 29, senior: 34 },
    education: { primary_or_below: 28, secondary: 35, vocational: 21, university: 16 },
    income: { low: 39, middle: 51, high: 10 },
    urbanization: { urban: 46, suburban: 12, rural: 42 },
  },
  GR_ISL: {
    ethnicity: { greek: 90, minority: 2, other: 8 },
    age: { young: 13, mid: 26, mature: 29, senior: 32 },
    education: { primary_or_below: 24, secondary: 33, vocational: 21, university: 22 },
    income: { low: 34, middle: 53, high: 13 },
    urbanization: { urban: 52, suburban: 14, rural: 34 },
  },
};

export default grRegionCensusData2019;
