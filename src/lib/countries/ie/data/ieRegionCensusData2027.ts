import type { IERegionLayer1 } from "./ieRegionCensusData";

/**
 * Ireland region census profiles for the 2027-default preset.
 *
 * Continuity calibration from CSO 2022 Census and 2022-2026 migration/ageing
 * trends: a younger, more diverse and more urban population than the 2019
 * base, with Dublin and the commuter belt carrying the largest non-Irish
 * shares and highest third-level attainment. Every dimension sums to 100.
 * Gameplay projections, not a 2027 census.
 */
export const ieRegionCensusData2027: Record<string, IERegionLayer1> = {
  DUB: {
    ethnicity: { irish: 68, uk_british: 3, eu_other: 13, rest_of_world: 16 },
    age: { young: 23, mid: 28, mature: 28, senior: 21 },
    education: { primary_or_less: 8, leaving_cert: 23, post_secondary: 17, third_level: 52 },
    income: { low: 21, middle: 47, high: 32 },
    urbanization: { urban: 93, suburban: 6, rural: 1 },
  },
  KIL: {
    ethnicity: { irish: 80, uk_british: 3, eu_other: 9, rest_of_world: 8 },
    age: { young: 22, mid: 27, mature: 29, senior: 22 },
    education: { primary_or_less: 9, leaving_cert: 27, post_secondary: 19, third_level: 45 },
    income: { low: 18, middle: 50, high: 32 },
    urbanization: { urban: 45, suburban: 40, rural: 15 },
  },
  MID: {
    ethnicity: { irish: 82, uk_british: 3, eu_other: 9, rest_of_world: 6 },
    age: { young: 23, mid: 25, mature: 28, senior: 24 },
    education: { primary_or_less: 12, leaving_cert: 32, post_secondary: 21, third_level: 35 },
    income: { low: 27, middle: 52, high: 21 },
    urbanization: { urban: 31, suburban: 34, rural: 35 },
  },
  WEX: {
    ethnicity: { irish: 83, uk_british: 4, eu_other: 8, rest_of_world: 5 },
    age: { young: 22, mid: 25, mature: 29, senior: 24 },
    education: { primary_or_less: 11, leaving_cert: 31, post_secondary: 21, third_level: 37 },
    income: { low: 26, middle: 52, high: 22 },
    urbanization: { urban: 35, suburban: 33, rural: 32 },
  },
  LIM: {
    ethnicity: { irish: 80, uk_british: 3, eu_other: 9, rest_of_world: 8 },
    age: { young: 23, mid: 27, mature: 28, senior: 22 },
    education: { primary_or_less: 9, leaving_cert: 28, post_secondary: 20, third_level: 43 },
    income: { low: 22, middle: 51, high: 27 },
    urbanization: { urban: 52, suburban: 27, rural: 21 },
  },
  COR: {
    ethnicity: { irish: 79, uk_british: 3, eu_other: 9, rest_of_world: 9 },
    age: { young: 23, mid: 27, mature: 28, senior: 22 },
    education: { primary_or_less: 8, leaving_cert: 26, post_secondary: 19, third_level: 47 },
    income: { low: 21, middle: 49, high: 30 },
    urbanization: { urban: 56, suburban: 25, rural: 19 },
  },
  GAL: {
    ethnicity: { irish: 80, uk_british: 3, eu_other: 9, rest_of_world: 8 },
    age: { young: 24, mid: 26, mature: 27, senior: 23 },
    education: { primary_or_less: 9, leaving_cert: 28, post_secondary: 19, third_level: 44 },
    income: { low: 24, middle: 49, high: 27 },
    urbanization: { urban: 41, suburban: 28, rural: 31 },
  },
  DON: {
    ethnicity: { irish: 84, uk_british: 6, eu_other: 5, rest_of_world: 5 },
    age: { young: 22, mid: 24, mature: 28, senior: 26 },
    education: { primary_or_less: 14, leaving_cert: 33, post_secondary: 21, third_level: 32 },
    income: { low: 30, middle: 50, high: 20 },
    urbanization: { urban: 26, suburban: 29, rural: 45 },
  },
};

export default ieRegionCensusData2027;
