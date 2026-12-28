import type { ATRegionLayer1 } from "@/lib/seeds/at/atRegionCensusData";

/**
 * Austria region census profiles for the 2027-default preset.
 *
 * Continuity calibration from Statistik Austria 2021-26 structure: Vienna is
 * the largest and most diverse city (higher immigrant share, older age), the
 * Alpine west is older and more rural, and tertiary attainment has risen
 * across all Länder. Every dimension sums to 100. Gameplay projections.
 */
export const atRegionCensusData2027: Record<string, ATRegionLayer1> = {
  AT_VIE: {
    ethnicity: { austrian: 74, minority: 4, other: 22 },
    age: { young: 16, mid: 27, mature: 27, senior: 30 },
    education: { primary_or_below: 14, secondary: 28, vocational: 23, university: 35 },
    income: { low: 20, middle: 55, high: 25 },
    urbanization: { urban: 96, suburban: 3, rural: 1 },
  },
  AT_NOE: {
    ethnicity: { austrian: 88, minority: 3, other: 9 },
    age: { young: 15, mid: 25, mature: 28, senior: 32 },
    education: { primary_or_below: 16, secondary: 33, vocational: 29, university: 22 },
    income: { low: 22, middle: 59, high: 19 },
    urbanization: { urban: 32, suburban: 26, rural: 42 },
  },
  AT_OOE: {
    ethnicity: { austrian: 88, minority: 2, other: 10 },
    age: { young: 16, mid: 25, mature: 28, senior: 31 },
    education: { primary_or_below: 16, secondary: 33, vocational: 29, university: 22 },
    income: { low: 21, middle: 59, high: 20 },
    urbanization: { urban: 43, suburban: 21, rural: 36 },
  },
  AT_STK: {
    ethnicity: { austrian: 88, minority: 4, other: 8 },
    age: { young: 15, mid: 25, mature: 28, senior: 32 },
    education: { primary_or_below: 17, secondary: 33, vocational: 28, university: 22 },
    income: { low: 24, middle: 58, high: 18 },
    urbanization: { urban: 41, suburban: 19, rural: 40 },
  },
  AT_TYR: {
    ethnicity: { austrian: 84, minority: 3, other: 13 },
    age: { young: 16, mid: 26, mature: 28, senior: 30 },
    education: { primary_or_below: 15, secondary: 32, vocational: 28, university: 25 },
    income: { low: 19, middle: 58, high: 23 },
    urbanization: { urban: 40, suburban: 19, rural: 41 },
  },
};

export default atRegionCensusData2027;
