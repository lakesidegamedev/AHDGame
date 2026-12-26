/**
 * Sweden Region Census Profiles — 1999-default.
 * Grounded in SCB population register (31 Dec 1999: pop 8.858M, foreign-born
 * ~11.2%), UN WPP 1999 age structure (median age 38.2, 18.6% 0-14, 64.1% 15-64,
 * 17.3% 65+), UN WUP/WDI 1999 urbanization (84.0% urban / 16.0% rural), and
 * Barro-Lee 2013 v2.2 (2000, pop 25+: 1.75% no schooling, 18.53% primary
 * highest, 56.64% secondary highest, 23.16% tertiary highest, 11.42 avg yrs).
 * Regional splits are model allocations calibrated to those national anchors.
 * Each dimension sums to 100.
 */
import type { SERegionLayer1 } from "./seRegionCensusData";

export const seRegionCensusData1999: Record<string, SERegionLayer1> = {
  SE_STH: {
    ethnicity: { swedish: 81, immigrant: 16, other: 3 },
    age: { young: 26, mid: 29, mature: 26, senior: 19 },
    education: { primary_or_below: 16, secondary: 37, vocational: 16, university: 31 },
    income: { low: 15, middle: 51, high: 34 },
    urbanization: { urban: 85, suburban: 13, rural: 2 },
  },
  SE_GOT: {
    ethnicity: { swedish: 85, immigrant: 13, other: 2 },
    age: { young: 24, mid: 28, mature: 26, senior: 22 },
    education: { primary_or_below: 19, secondary: 41, vocational: 16, university: 24 },
    income: { low: 18, middle: 57, high: 25 },
    urbanization: { urban: 74, suburban: 15, rural: 11 },
  },
  SE_SKA: {
    ethnicity: { swedish: 86, immigrant: 12, other: 2 },
    age: { young: 24, mid: 27, mature: 26, senior: 23 },
    education: { primary_or_below: 20, secondary: 40, vocational: 16, university: 24 },
    income: { low: 21, middle: 56, high: 23 },
    urbanization: { urban: 68, suburban: 16, rural: 16 },
  },
  SE_EAS: {
    ethnicity: { swedish: 88, immigrant: 10, other: 2 },
    age: { young: 23, mid: 27, mature: 27, senior: 23 },
    education: { primary_or_below: 21, secondary: 42, vocational: 16, university: 21 },
    income: { low: 20, middle: 59, high: 21 },
    urbanization: { urban: 64, suburban: 17, rural: 19 },
  },
  SE_SML: {
    ethnicity: { swedish: 91, immigrant: 8, other: 1 },
    age: { young: 21, mid: 25, mature: 28, senior: 26 },
    education: { primary_or_below: 24, secondary: 44, vocational: 15, university: 17 },
    income: { low: 22, middle: 60, high: 18 },
    urbanization: { urban: 54, suburban: 19, rural: 27 },
  },
  SE_VML: {
    ethnicity: { swedish: 89, immigrant: 10, other: 1 },
    age: { young: 22, mid: 26, mature: 27, senior: 25 },
    education: { primary_or_below: 24, secondary: 44, vocational: 15, university: 17 },
    income: { low: 23, middle: 60, high: 17 },
    urbanization: { urban: 59, suburban: 18, rural: 23 },
  },
  SE_NOR: {
    ethnicity: { swedish: 92, immigrant: 7, other: 1 },
    age: { young: 21, mid: 25, mature: 28, senior: 26 },
    education: { primary_or_below: 23, secondary: 44, vocational: 15, university: 18 },
    income: { low: 24, middle: 60, high: 16 },
    urbanization: { urban: 52, suburban: 19, rural: 29 },
  },
  SE_UPP: {
    ethnicity: { swedish: 88, immigrant: 10, other: 2 },
    age: { young: 26, mid: 27, mature: 25, senior: 22 },
    education: { primary_or_below: 18, secondary: 39, vocational: 16, university: 27 },
    income: { low: 19, middle: 56, high: 25 },
    urbanization: { urban: 61, suburban: 18, rural: 21 },
  },
};

export default seRegionCensusData1999;
