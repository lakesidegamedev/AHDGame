/**
 * Nigeria Region Census Profiles, 2027 continuity calibration.
 *
 * Projected from `ngRegionCensusData` (2019 NPC/NBS estimates) to January 2027:
 * continued urbanization, modest schooling gains, and gradual aging. Every
 * dimension sums to 100 and remains distinct from 2019.
 */

import type { NGRegionLayer1 } from "@/lib/seeds/ng/ngRegionCensusData";

export const ngRegionCensusData2027: Record<string, NGRegionLayer1> = {
  NORTH_WEST: {
    religion: { muslim: 80, christian: 18, other: 2 },
    ethnicity: { hausa_fulani: 75, yoruba: 2, igbo: 1, minority: 22 },
    age: { young: 53, mid: 26, mature: 14, senior: 7 },
    education: { basic: 66, secondary: 24, tertiary: 10 },
    income: { low: 57, middle: 32, high: 11 },
    urbanization: { urban: 34, suburban: 16, rural: 50 },
  },
  NORTH_EAST: {
    religion: { muslim: 60, christian: 38, other: 2 },
    ethnicity: { hausa_fulani: 45, yoruba: 1, igbo: 1, minority: 53 },
    age: { young: 54, mid: 26, mature: 13, senior: 7 },
    education: { basic: 68, secondary: 22, tertiary: 10 },
    income: { low: 62, middle: 29, high: 9 },
    urbanization: { urban: 29, suburban: 16, rural: 55 },
  },
  NORTH_CENTRAL: {
    religion: { muslim: 40, christian: 58, other: 2 },
    ethnicity: { hausa_fulani: 5, yoruba: 3, igbo: 2, minority: 90 },
    age: { young: 52, mid: 27, mature: 14, senior: 7 },
    education: { basic: 56, secondary: 30, tertiary: 14 },
    income: { low: 52, middle: 34, high: 14 },
    urbanization: { urban: 39, suburban: 21, rural: 40 },
  },
  SOUTH_WEST: {
    religion: { muslim: 45, christian: 52, other: 3 },
    ethnicity: { hausa_fulani: 2, yoruba: 88, igbo: 1, minority: 9 },
    age: { young: 50, mid: 28, mature: 15, senior: 7 },
    education: { basic: 31, secondary: 41, tertiary: 28 },
    income: { low: 32, middle: 42, high: 26 },
    urbanization: { urban: 64, suburban: 19, rural: 17 },
  },
  SOUTH_SOUTH: {
    religion: { muslim: 2, christian: 96, other: 2 },
    ethnicity: { hausa_fulani: 1, yoruba: 3, igbo: 8, minority: 88 },
    age: { young: 51, mid: 27, mature: 14, senior: 8 },
    education: { basic: 41, secondary: 37, tertiary: 22 },
    income: { low: 37, middle: 40, high: 23 },
    urbanization: { urban: 49, suburban: 25, rural: 26 },
  },
  SOUTH_EAST: {
    religion: { muslim: 1, christian: 97, other: 2 },
    ethnicity: { hausa_fulani: 1, yoruba: 1, igbo: 92, minority: 6 },
    age: { young: 51, mid: 28, mature: 14, senior: 7 },
    education: { basic: 36, secondary: 39, tertiary: 25 },
    income: { low: 35, middle: 42, high: 23 },
    urbanization: { urban: 49, suburban: 25, rural: 26 },
  },
};

export default ngRegionCensusData2027;
