/**
 * Nigeria Region Census Profiles — 1999-default.
 * No census occurred between 1991 and 2006; national anchors are UN WPP
 * modelled estimates via WDI (1999: pop 123.0M, median age 16.8, 43.8% 0-14,
 * 53.2% 15-64, 3.05% 65+, 42.4% urban / 57.6% rural). Barro-Lee excludes
 * Nigeria; education uses the nearest UIS attainment anchors (2006: 59.5% at
 * least primary, 44.9% upper secondary; 2003 adult literacy 54.8%) allocated
 * across the six zones. Each dimension sums to 100.
 */
import type { NGRegionLayer1 } from "./ngRegionCensusData";

export const ngRegionCensusData1999: Record<string, NGRegionLayer1> = {
  NORTH_WEST: {
    religion: { muslim: 81, christian: 17, other: 2 },
    ethnicity: { hausa_fulani: 76, yoruba: 2, igbo: 1, minority: 21 },
    age: { young: 63, mid: 22, mature: 11, senior: 4 },
    education: { basic: 74, secondary: 21, tertiary: 5 },
    income: { low: 69, middle: 24, high: 7 },
    urbanization: { urban: 20, suburban: 10, rural: 70 },
  },
  NORTH_EAST: {
    religion: { muslim: 61, christian: 37, other: 2 },
    ethnicity: { hausa_fulani: 46, yoruba: 1, igbo: 1, minority: 52 },
    age: { young: 62, mid: 23, mature: 11, senior: 4 },
    education: { basic: 76, secondary: 19, tertiary: 5 },
    income: { low: 71, middle: 23, high: 6 },
    urbanization: { urban: 16, suburban: 10, rural: 74 },
  },
  NORTH_CENTRAL: {
    religion: { muslim: 41, christian: 57, other: 2 },
    ethnicity: { hausa_fulani: 6, yoruba: 3, igbo: 2, minority: 89 },
    age: { young: 59, mid: 24, mature: 12, senior: 5 },
    education: { basic: 58, secondary: 32, tertiary: 10 },
    income: { low: 57, middle: 32, high: 11 },
    urbanization: { urban: 26, suburban: 14, rural: 60 },
  },
  SOUTH_WEST: {
    religion: { muslim: 44, christian: 53, other: 3 },
    ethnicity: { hausa_fulani: 2, yoruba: 86, igbo: 2, minority: 10 },
    age: { young: 56, mid: 26, mature: 13, senior: 5 },
    education: { basic: 36, secondary: 45, tertiary: 19 },
    income: { low: 36, middle: 43, high: 21 },
    urbanization: { urban: 48, suburban: 18, rural: 34 },
  },
  SOUTH_SOUTH: {
    religion: { muslim: 2, christian: 95, other: 3 },
    ethnicity: { hausa_fulani: 1, yoruba: 3, igbo: 8, minority: 88 },
    age: { young: 58, mid: 25, mature: 12, senior: 5 },
    education: { basic: 44, secondary: 42, tertiary: 14 },
    income: { low: 45, middle: 40, high: 15 },
    urbanization: { urban: 33, suburban: 16, rural: 51 },
  },
  SOUTH_EAST: {
    religion: { muslim: 1, christian: 96, other: 3 },
    ethnicity: { hausa_fulani: 1, yoruba: 1, igbo: 92, minority: 6 },
    age: { young: 57, mid: 25, mature: 13, senior: 5 },
    education: { basic: 41, secondary: 43, tertiary: 16 },
    income: { low: 42, middle: 41, high: 17 },
    urbanization: { urban: 35, suburban: 17, rural: 48 },
  },
};

export default ngRegionCensusData1999;
