/**
 * Turkey Region Census Profiles — 1999-default.
 * Anchored on the 2000 Census (DIE, Oct 2000: 67.8M) and UN WPP 1999
 * estimates via WDI (64.6M, median age 23.7, 30.8% 0-14, 63.6% 15-64,
 * 5.65% 65+, 58.1% urban / 41.9% rural). Education anchored on Barro-Lee
 * 2013 v2.2 (2000, pop 25+: 20.1% no schooling, 52.7% primary highest,
 * 17.4% secondary highest, 9.6% tertiary highest, 5.54 avg yrs), mapped
 * into primary_or_below / secondary / vocational / university across the
 * eight macro-regions. Each dimension sums to 100.
 */
import type { TRRegionLayer1 } from "./trRegionCensusData";

export const trRegionCensusData1999: Record<string, TRRegionLayer1> = {
  TR_IST: {
    ethnicity: { turkish: 85, kurdish: 12, other: 3 },
    age: { young: 36, mid: 34, mature: 21, senior: 9 },
    education: { primary_or_below: 58, secondary: 19, vocational: 8, university: 15 },
    income: { low: 29, middle: 49, high: 22 },
    urbanization: { urban: 76, suburban: 14, rural: 10 },
  },
  TR_ANK: {
    ethnicity: { turkish: 88, kurdish: 10, other: 2 },
    age: { young: 35, mid: 33, mature: 22, senior: 10 },
    education: { primary_or_below: 56, secondary: 19, vocational: 8, university: 17 },
    income: { low: 28, middle: 50, high: 22 },
    urbanization: { urban: 65, suburban: 13, rural: 22 },
  },
  TR_IZM: {
    ethnicity: { turkish: 90, kurdish: 7, other: 3 },
    age: { young: 33, mid: 33, mature: 23, senior: 11 },
    education: { primary_or_below: 60, secondary: 18, vocational: 8, university: 14 },
    income: { low: 28, middle: 52, high: 20 },
    urbanization: { urban: 61, suburban: 12, rural: 27 },
  },
  TR_MED: {
    ethnicity: { turkish: 80, kurdish: 18, other: 2 },
    age: { young: 39, mid: 32, mature: 20, senior: 9 },
    education: { primary_or_below: 69, secondary: 15, vocational: 7, university: 9 },
    income: { low: 36, middle: 49, high: 15 },
    urbanization: { urban: 48, suburban: 12, rural: 40 },
  },
  TR_BLA: {
    ethnicity: { turkish: 93, kurdish: 5, other: 2 },
    age: { young: 35, mid: 31, mature: 22, senior: 12 },
    education: { primary_or_below: 74, secondary: 14, vocational: 6, university: 6 },
    income: { low: 39, middle: 48, high: 13 },
    urbanization: { urban: 36, suburban: 10, rural: 54 },
  },
  TR_ESA: {
    ethnicity: { turkish: 53, kurdish: 45, other: 2 },
    age: { young: 44, mid: 30, mature: 18, senior: 8 },
    education: { primary_or_below: 80, secondary: 10, vocational: 5, university: 5 },
    income: { low: 56, middle: 37, high: 7 },
    urbanization: { urban: 34, suburban: 9, rural: 57 },
  },
  TR_SEA: {
    ethnicity: { turkish: 29, kurdish: 69, other: 2 },
    age: { young: 47, mid: 30, mature: 16, senior: 7 },
    education: { primary_or_below: 84, secondary: 8, vocational: 4, university: 4 },
    income: { low: 60, middle: 34, high: 6 },
    urbanization: { urban: 39, suburban: 9, rural: 52 },
  },
  TR_CEN: {
    ethnicity: { turkish: 88, kurdish: 10, other: 2 },
    age: { young: 37, mid: 31, mature: 21, senior: 11 },
    education: { primary_or_below: 73, secondary: 14, vocational: 6, university: 7 },
    income: { low: 38, middle: 50, high: 12 },
    urbanization: { urban: 42, suburban: 11, rural: 47 },
  },
};

export default trRegionCensusData1999;
