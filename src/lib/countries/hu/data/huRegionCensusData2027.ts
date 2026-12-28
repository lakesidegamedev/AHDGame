import type { HURegionLayer1 } from "@/lib/seeds/hu/huRegionCensusData";

/**
 * Hungary region census profiles for the 2027-default preset.
 *
 * Continuity calibration from KSH 2022 Census structure: an ageing, urbanised
 * society with Budapest far ahead on tertiary education and income, a
 * shrinking rural periphery, and the Roma/German/Slovak minorities still
 * concentrated outside the capital. Every dimension sums to 100.
 */
export const huRegionCensusData2027: Record<string, HURegionLayer1> = {
  HU_BUD: {
    ethnicity: { hungarian: 94, minority: 4, other: 2 },
    age: { young: 16, mid: 26, mature: 29, senior: 29 },
    education: { primary_or_below: 7, secondary: 26, vocational: 20, university: 47 },
    income: { low: 13, middle: 51, high: 36 },
    urbanization: { urban: 94, suburban: 4, rural: 2 },
  },
  HU_PES: {
    ethnicity: { hungarian: 93, minority: 5, other: 2 },
    age: { young: 17, mid: 26, mature: 29, senior: 28 },
    education: { primary_or_below: 12, secondary: 32, vocational: 23, university: 33 },
    income: { low: 17, middle: 55, high: 28 },
    urbanization: { urban: 46, suburban: 34, rural: 20 },
  },
  HU_TRW: {
    ethnicity: { hungarian: 93, minority: 5, other: 2 },
    age: { young: 15, mid: 26, mature: 29, senior: 30 },
    education: { primary_or_below: 13, secondary: 33, vocational: 24, university: 30 },
    income: { low: 18, middle: 56, high: 26 },
    urbanization: { urban: 56, suburban: 13, rural: 31 },
  },
  HU_TRS: {
    ethnicity: { hungarian: 88, minority: 10, other: 2 },
    age: { young: 15, mid: 25, mature: 28, senior: 32 },
    education: { primary_or_below: 18, secondary: 34, vocational: 24, university: 24 },
    income: { low: 25, middle: 55, high: 20 },
    urbanization: { urban: 50, suburban: 12, rural: 38 },
  },
  HU_NOR: {
    ethnicity: { hungarian: 87, minority: 11, other: 2 },
    age: { young: 16, mid: 25, mature: 28, senior: 31 },
    education: { primary_or_below: 20, secondary: 34, vocational: 24, university: 22 },
    income: { low: 27, middle: 54, high: 19 },
    urbanization: { urban: 49, suburban: 12, rural: 39 },
  },
  HU_ALF: {
    ethnicity: { hungarian: 89, minority: 9, other: 2 },
    age: { young: 16, mid: 25, mature: 28, senior: 31 },
    education: { primary_or_below: 19, secondary: 34, vocational: 24, university: 23 },
    income: { low: 26, middle: 55, high: 19 },
    urbanization: { urban: 45, suburban: 11, rural: 44 },
  },
};

export default huRegionCensusData2027;
