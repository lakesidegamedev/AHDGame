/**
 * Nigeria Region Census Profiles — 2019-default.
 * All 2019 Nigeria figures are ESTIMATES AND PROJECTIONS (no census since 2006):
 * UN WPP 2019 age structure (median age 18.1, 2.7% aged 65+ of total pop),
 * NDHS 2018 education survey (ages 15 to 49), NLSS 2018/19 poverty survey
 * (40.1% national headcount, 52.1% rural / 18.0% urban, Gini 35.1), and UN
 * WUP/WDI 2019 urbanization (51.2% urban / 48.8% rural). Zonal splits are
 * model allocations calibrated to those national surveys. Each dim sums to 100.
 */
import type { NGRegionLayer1 } from "./ngRegionCensusData";

export const ngRegionCensusData2019: Record<string, NGRegionLayer1> = {
  NORTH_WEST: {
    religion: { muslim: 82, christian: 16, other: 2 },
    ethnicity: { hausa_fulani: 76, yoruba: 2, igbo: 1, minority: 21 },
    age: { young: 61, mid: 24, mature: 11, senior: 4 },
    education: { basic: 64, secondary: 28, tertiary: 8 },
    income: { low: 62, middle: 30, high: 8 },
    urbanization: { urban: 24, suburban: 14, rural: 62 },
  },
  NORTH_EAST: {
    religion: { muslim: 62, christian: 36, other: 2 },
    ethnicity: { hausa_fulani: 46, yoruba: 1, igbo: 1, minority: 52 },
    age: { young: 60, mid: 25, mature: 11, senior: 4 },
    education: { basic: 60, secondary: 31, tertiary: 9 },
    income: { low: 58, middle: 32, high: 10 },
    urbanization: { urban: 20, suburban: 14, rural: 66 },
  },
  NORTH_CENTRAL: {
    religion: { muslim: 42, christian: 56, other: 2 },
    ethnicity: { hausa_fulani: 6, yoruba: 3, igbo: 2, minority: 89 },
    age: { young: 58, mid: 26, mature: 12, senior: 4 },
    education: { basic: 44, secondary: 42, tertiary: 14 },
    income: { low: 45, middle: 40, high: 15 },
    urbanization: { urban: 32, suburban: 18, rural: 50 },
  },
  SOUTH_WEST: {
    religion: { muslim: 44, christian: 54, other: 2 },
    ethnicity: { hausa_fulani: 3, yoruba: 85, igbo: 3, minority: 9 },
    age: { young: 55, mid: 27, mature: 13, senior: 5 },
    education: { basic: 22, secondary: 54, tertiary: 24 },
    income: { low: 22, middle: 48, high: 30 },
    urbanization: { urban: 58, suburban: 20, rural: 22 },
  },
  SOUTH_SOUTH: {
    religion: { muslim: 2, christian: 96, other: 2 },
    ethnicity: { hausa_fulani: 1, yoruba: 3, igbo: 8, minority: 88 },
    age: { young: 56, mid: 26, mature: 13, senior: 5 },
    education: { basic: 28, secondary: 53, tertiary: 19 },
    income: { low: 32, middle: 46, high: 22 },
    urbanization: { urban: 42, suburban: 20, rural: 38 },
  },
  SOUTH_EAST: {
    religion: { muslim: 1, christian: 97, other: 2 },
    ethnicity: { hausa_fulani: 1, yoruba: 1, igbo: 92, minority: 6 },
    age: { young: 55, mid: 26, mature: 14, senior: 5 },
    education: { basic: 26, secondary: 54, tertiary: 20 },
    income: { low: 30, middle: 47, high: 23 },
    urbanization: { urban: 44, suburban: 20, rural: 36 },
  },
};

export default ngRegionCensusData2019;
