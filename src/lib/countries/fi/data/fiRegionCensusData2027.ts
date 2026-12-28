import type { FIRegionLayer1 } from "@/lib/seeds/fi/fiRegionCensusData";

/**
 * Finland region census profiles for the 2027-default preset.
 *
 * Continuity calibration from Statistics Finland 2021-26 structure: Uusimaa
 * dominates population growth, education and foreign-born share while east,
 * central and Lapland regions age and lose residents; Swedish-speaking
 * minority remains concentrated along the south and Ostrobothnian coasts.
 * Every dimension sums to 100. Gameplay projections.
 */
export const fiRegionCensusData2027: Record<string, FIRegionLayer1> = {
  FI_UUS: {
    ethnicity: { finnish: 77, minority: 7, other: 16 },
    age: { young: 17, mid: 27, mature: 27, senior: 29 },
    education: { primary_or_below: 10, secondary: 28, vocational: 23, university: 39 },
    income: { low: 17, middle: 52, high: 31 },
    urbanization: { urban: 88, suburban: 10, rural: 2 },
  },
  FI_SW: {
    ethnicity: { finnish: 87, minority: 6, other: 7 },
    age: { young: 15, mid: 25, mature: 28, senior: 32 },
    education: { primary_or_below: 16, secondary: 31, vocational: 26, university: 27 },
    income: { low: 23, middle: 56, high: 21 },
    urbanization: { urban: 63, suburban: 16, rural: 21 },
  },
  FI_HAM: {
    ethnicity: { finnish: 93, minority: 2, other: 5 },
    age: { young: 15, mid: 25, mature: 28, senior: 32 },
    education: { primary_or_below: 17, secondary: 32, vocational: 27, university: 24 },
    income: { low: 25, middle: 57, high: 18 },
    urbanization: { urban: 60, suburban: 16, rural: 24 },
  },
  FI_EAS: {
    ethnicity: { finnish: 95, minority: 1, other: 4 },
    age: { young: 12, mid: 22, mature: 28, senior: 38 },
    education: { primary_or_below: 21, secondary: 34, vocational: 27, university: 18 },
    income: { low: 33, middle: 54, high: 13 },
    urbanization: { urban: 48, suburban: 14, rural: 38 },
  },
  FI_OST: {
    ethnicity: { finnish: 90, minority: 7, other: 3 },
    age: { young: 15, mid: 24, mature: 28, senior: 33 },
    education: { primary_or_below: 20, secondary: 33, vocational: 27, university: 20 },
    income: { low: 29, middle: 56, high: 15 },
    urbanization: { urban: 48, suburban: 14, rural: 38 },
  },
  FI_LAP: {
    ethnicity: { finnish: 91, minority: 4, other: 5 },
    age: { young: 13, mid: 23, mature: 27, senior: 37 },
    education: { primary_or_below: 20, secondary: 33, vocational: 27, university: 20 },
    income: { low: 30, middle: 56, high: 14 },
    urbanization: { urban: 47, suburban: 13, rural: 40 },
  },
};

export default fiRegionCensusData2027;
