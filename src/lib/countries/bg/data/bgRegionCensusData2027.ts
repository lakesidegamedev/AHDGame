/**
 * Bulgaria NUTS II region census profiles for the 2027-default preset.
 *
 * Continuity calibration from the 2021 Census structure: a shrinking, very
 * old population, Roma and Turkish minorities concentrated in the northeast
 * and south, and Sofia's Southwestern region far ahead on education and
 * income. Every dimension sums to 100. Gameplay projections.
 */
export const bgRegionCensusData2027 = {
  BG31: {
    ethnicity: { bulgarian: 84, turkish: 6, other: 10 },
    age: { young: 12, mid: 23, mature: 28, senior: 37 },
    education: { primary_or_below: 24, secondary: 35, vocational: 23, university: 18 },
    income: { low: 42, middle: 49, high: 9 },
    urbanization: { urban: 48, suburban: 13, rural: 39 },
  },
  BG32: {
    ethnicity: { bulgarian: 86, turkish: 5, other: 9 },
    age: { young: 12, mid: 23, mature: 28, senior: 37 },
    education: { primary_or_below: 23, secondary: 35, vocational: 23, university: 19 },
    income: { low: 40, middle: 50, high: 10 },
    urbanization: { urban: 54, suburban: 13, rural: 33 },
  },
  BG33: {
    ethnicity: { bulgarian: 80, turkish: 12, other: 8 },
    age: { young: 12, mid: 23, mature: 28, senior: 37 },
    education: { primary_or_below: 21, secondary: 35, vocational: 23, university: 21 },
    income: { low: 38, middle: 51, high: 11 },
    urbanization: { urban: 61, suburban: 14, rural: 25 },
  },
  BG34: {
    ethnicity: { bulgarian: 84, turkish: 6, other: 10 },
    age: { young: 13, mid: 24, mature: 28, senior: 35 },
    education: { primary_or_below: 24, secondary: 35, vocational: 22, university: 19 },
    income: { low: 39, middle: 50, high: 11 },
    urbanization: { urban: 62, suburban: 14, rural: 24 },
  },
  BG41: {
    ethnicity: { bulgarian: 90, turkish: 2, other: 8 },
    age: { young: 14, mid: 25, mature: 28, senior: 33 },
    education: { primary_or_below: 10, secondary: 29, vocational: 21, university: 40 },
    income: { low: 20, middle: 53, high: 27 },
    urbanization: { urban: 80, suburban: 12, rural: 8 },
  },
  BG42: {
    ethnicity: { bulgarian: 82, turkish: 9, other: 9 },
    age: { young: 13, mid: 24, mature: 28, senior: 35 },
    education: { primary_or_below: 20, secondary: 34, vocational: 22, university: 24 },
    income: { low: 34, middle: 52, high: 14 },
    urbanization: { urban: 58, suburban: 14, rural: 28 },
  },
};

export default bgRegionCensusData2027;
