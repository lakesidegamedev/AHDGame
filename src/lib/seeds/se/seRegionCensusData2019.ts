/**
 * Sweden Region Census Profiles — 2019-default (register-based estimates).
 * Grounded in SCB population register (31 Dec 2019: 19.6% foreign-born),
 * SCB UF0506B education attainment (ages 25 to 64: 11% pre-secondary, 43% upper
 * secondary, 16% short post-secondary, 30% university/postgraduate), UN WPP
 * 2019 age structure (median age 40.5, 20.0% aged 65+), and UN WUP/WDI 2019
 * urbanization (88% urban / 12% rural). Regional splits are model allocations
 * calibrated to those national anchors. Each dimension sums to 100.
 */
import type { SERegionLayer1 } from "./seRegionCensusData";

export const seRegionCensusData2019: Record<string, SERegionLayer1> = {
  SE_STH: {
    ethnicity: { swedish: 72, immigrant: 26, other: 2 },
    age: { young: 25, mid: 30, mature: 25, senior: 20 },
    education: { primary_or_below: 9, secondary: 36, vocational: 15, university: 40 },
    income: { low: 14, middle: 48, high: 38 },
    urbanization: { urban: 84, suburban: 14, rural: 2 },
  },
  SE_GOT: {
    ethnicity: { swedish: 77, immigrant: 21, other: 2 },
    age: { young: 23, mid: 28, mature: 26, senior: 23 },
    education: { primary_or_below: 11, secondary: 42, vocational: 16, university: 31 },
    income: { low: 16, middle: 56, high: 28 },
    urbanization: { urban: 72, suburban: 18, rural: 10 },
  },
  SE_SKA: {
    ethnicity: { swedish: 76, immigrant: 22, other: 2 },
    age: { young: 23, mid: 28, mature: 25, senior: 24 },
    education: { primary_or_below: 12, secondary: 41, vocational: 16, university: 31 },
    income: { low: 20, middle: 54, high: 26 },
    urbanization: { urban: 70, suburban: 18, rural: 12 },
  },
  SE_EAS: {
    ethnicity: { swedish: 80, immigrant: 18, other: 2 },
    age: { young: 22, mid: 27, mature: 26, senior: 25 },
    education: { primary_or_below: 12, secondary: 45, vocational: 16, university: 27 },
    income: { low: 19, middle: 57, high: 24 },
    urbanization: { urban: 66, suburban: 19, rural: 15 },
  },
  SE_SML: {
    ethnicity: { swedish: 84, immigrant: 14, other: 2 },
    age: { young: 20, mid: 25, mature: 27, senior: 28 },
    education: { primary_or_below: 14, secondary: 48, vocational: 16, university: 22 },
    income: { low: 20, middle: 58, high: 22 },
    urbanization: { urban: 56, suburban: 22, rural: 22 },
  },
  SE_VML: {
    ethnicity: { swedish: 83, immigrant: 15, other: 2 },
    age: { young: 20, mid: 25, mature: 27, senior: 28 },
    education: { primary_or_below: 14, secondary: 49, vocational: 16, university: 21 },
    income: { low: 22, middle: 58, high: 20 },
    urbanization: { urban: 60, suburban: 20, rural: 20 },
  },
  SE_NOR: {
    ethnicity: { swedish: 86, immigrant: 12, other: 2 },
    age: { young: 19, mid: 24, mature: 28, senior: 29 },
    education: { primary_or_below: 13, secondary: 48, vocational: 16, university: 23 },
    income: { low: 23, middle: 58, high: 19 },
    urbanization: { urban: 54, suburban: 22, rural: 24 },
  },
  SE_UPP: {
    ethnicity: { swedish: 82, immigrant: 16, other: 2 },
    age: { young: 25, mid: 27, mature: 24, senior: 24 },
    education: { primary_or_below: 11, secondary: 42, vocational: 15, university: 32 },
    income: { low: 18, middle: 54, high: 28 },
    urbanization: { urban: 64, suburban: 20, rural: 16 },
  },
};

export default seRegionCensusData2019;
