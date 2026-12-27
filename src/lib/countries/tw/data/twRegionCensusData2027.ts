/**
 * Taiwan macro-region census profiles for `2027-default`.
 * Every dimension sums to 100.
 */
export interface TWRegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const twRegionCensusData2027: Record<string, TWRegionLayer1> = {
  TW_NOR: {
    ethnicity: { hoklo: 62, hakka: 14, mainland_origin: 21, indigenous_other: 3 },
    age: { young: 19, mid: 25, mature: 34, senior: 22 },
    education: { primary_or_below: 7, secondary: 24, vocational: 20, university: 49 },
    income: { low: 17, middle: 48, high: 35 },
    urbanization: { urban: 74, suburban: 22, rural: 4 },
  },
  TW_CEN: {
    ethnicity: { hoklo: 70, hakka: 16, mainland_origin: 10, indigenous_other: 4 },
    age: { young: 19, mid: 24, mature: 34, senior: 23 },
    education: { primary_or_below: 11, secondary: 30, vocational: 24, university: 35 },
    income: { low: 25, middle: 52, high: 23 },
    urbanization: { urban: 46, suburban: 34, rural: 20 },
  },
  TW_SOU: {
    ethnicity: { hoklo: 78, hakka: 9, mainland_origin: 10, indigenous_other: 3 },
    age: { young: 18, mid: 23, mature: 34, senior: 25 },
    education: { primary_or_below: 12, secondary: 30, vocational: 23, university: 35 },
    income: { low: 27, middle: 51, high: 22 },
    urbanization: { urban: 48, suburban: 32, rural: 20 },
  },
  TW_EAS: {
    ethnicity: { hoklo: 44, hakka: 18, mainland_origin: 12, indigenous_other: 26 },
    age: { young: 17, mid: 22, mature: 34, senior: 27 },
    education: { primary_or_below: 15, secondary: 34, vocational: 23, university: 28 },
    income: { low: 34, middle: 50, high: 16 },
    urbanization: { urban: 22, suburban: 30, rural: 48 },
  },
  TW_OFF: {
    ethnicity: { hoklo: 76, hakka: 4, mainland_origin: 16, indigenous_other: 4 },
    age: { young: 18, mid: 23, mature: 34, senior: 25 },
    education: { primary_or_below: 14, secondary: 33, vocational: 22, university: 31 },
    income: { low: 30, middle: 51, high: 19 },
    urbanization: { urban: 18, suburban: 34, rural: 48 },
  },
};

export default twRegionCensusData2027;
