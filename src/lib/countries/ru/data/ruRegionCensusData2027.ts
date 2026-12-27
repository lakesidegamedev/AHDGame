/**
 * Russian Federation region census profiles for the 2027-default preset.
 *
 * Continuity calibration from the 2021 Rosstat census macroregional structure:
 * an ageing, urbanised population with a younger, higher-fertility North
 * Caucasus and a more traditional, lower-income countryside. Uses the same
 * Soviet-era broad ethnicity buckets as the Cold-War bundle so displays and
 * cohort readers keep one shape. Each dimension sums to 100.
 */
import type { SURegionLayer1 } from "./ruRegionCensusData";

export const ruRegionCensusData2027: Record<string, SURegionLayer1> = {
  CEN: {
    ethnicity: { russian: 91, ukrainian: 1, central_asian: 1, caucasian: 2, other: 5 },
    age: { young: 17, mid: 26, mature: 28, senior: 29 },
    education: { primary_or_below: 12, secondary: 33, vocational: 25, university: 30 },
    income: { low: 20, middle: 52, high: 28 },
    urbanization: { urban: 82, suburban: 8, rural: 10 },
  },
  NWR: {
    ethnicity: { russian: 89, ukrainian: 1, central_asian: 1, caucasian: 2, other: 7 },
    age: { young: 16, mid: 26, mature: 28, senior: 30 },
    education: { primary_or_below: 14, secondary: 34, vocational: 24, university: 28 },
    income: { low: 23, middle: 52, high: 25 },
    urbanization: { urban: 80, suburban: 8, rural: 12 },
  },
  NOR: {
    ethnicity: { russian: 86, ukrainian: 1, central_asian: 1, caucasian: 1, other: 11 },
    age: { young: 17, mid: 26, mature: 28, senior: 29 },
    education: { primary_or_below: 17, secondary: 35, vocational: 26, university: 22 },
    income: { low: 26, middle: 55, high: 19 },
    urbanization: { urban: 72, suburban: 10, rural: 18 },
  },
  CBE: {
    ethnicity: { russian: 91, ukrainian: 2, central_asian: 1, caucasian: 2, other: 4 },
    age: { young: 16, mid: 25, mature: 28, senior: 31 },
    education: { primary_or_below: 17, secondary: 37, vocational: 26, university: 20 },
    income: { low: 30, middle: 54, high: 16 },
    urbanization: { urban: 64, suburban: 11, rural: 25 },
  },
  VOL: {
    ethnicity: { russian: 72, ukrainian: 1, central_asian: 2, caucasian: 2, other: 23 },
    age: { young: 17, mid: 25, mature: 27, senior: 31 },
    education: { primary_or_below: 16, secondary: 35, vocational: 27, university: 22 },
    income: { low: 28, middle: 55, high: 17 },
    urbanization: { urban: 74, suburban: 9, rural: 17 },
  },
  NCA: {
    ethnicity: { russian: 55, ukrainian: 1, central_asian: 1, caucasian: 36, other: 7 },
    age: { young: 23, mid: 27, mature: 26, senior: 24 },
    education: { primary_or_below: 18, secondary: 38, vocational: 23, university: 21 },
    income: { low: 35, middle: 53, high: 12 },
    urbanization: { urban: 54, suburban: 11, rural: 35 },
  },
  URA: {
    ethnicity: { russian: 79, ukrainian: 1, central_asian: 2, caucasian: 2, other: 16 },
    age: { young: 17, mid: 26, mature: 27, senior: 30 },
    education: { primary_or_below: 14, secondary: 35, vocational: 27, university: 24 },
    income: { low: 24, middle: 57, high: 19 },
    urbanization: { urban: 76, suburban: 9, rural: 15 },
  },
  WSB: {
    ethnicity: { russian: 84, ukrainian: 1, central_asian: 2, caucasian: 1, other: 12 },
    age: { young: 18, mid: 26, mature: 27, senior: 29 },
    education: { primary_or_below: 16, secondary: 36, vocational: 26, university: 22 },
    income: { low: 25, middle: 57, high: 18 },
    urbanization: { urban: 75, suburban: 10, rural: 15 },
  },
  ESB: {
    ethnicity: { russian: 76, ukrainian: 1, central_asian: 3, caucasian: 2, other: 18 },
    age: { young: 20, mid: 26, mature: 26, senior: 28 },
    education: { primary_or_below: 17, secondary: 36, vocational: 25, university: 22 },
    income: { low: 28, middle: 56, high: 16 },
    urbanization: { urban: 72, suburban: 10, rural: 18 },
  },
  FEA: {
    ethnicity: { russian: 80, ukrainian: 1, central_asian: 2, caucasian: 2, other: 15 },
    age: { young: 17, mid: 26, mature: 27, senior: 30 },
    education: { primary_or_below: 17, secondary: 35, vocational: 26, university: 22 },
    income: { low: 27, middle: 56, high: 17 },
    urbanization: { urban: 76, suburban: 9, rural: 15 },
  },
};

export default ruRegionCensusData2027;
