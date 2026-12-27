/**
 * India macro-region census profiles for `2027-default` (continuity calibration).
 * Every dimension sums to 100.
 */
export interface INRegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const inRegionCensusData2027: Record<string, INRegionLayer1> = {
  IN_NOR: {
    ethnicity: { indo_aryan: 92, dravidian: 2, tibeto_burman: 2, austroasiatic_other: 4 },
    age: { young: 34, mid: 29, mature: 25, senior: 12 },
    education: { primary_or_below: 34, secondary: 36, vocational: 11, university: 19 },
    income: { low: 46, middle: 42, high: 12 },
    urbanization: { urban: 28, suburban: 18, rural: 54 },
  },
  IN_WES: {
    ethnicity: { indo_aryan: 88, dravidian: 5, tibeto_burman: 1, austroasiatic_other: 6 },
    age: { young: 29, mid: 30, mature: 27, senior: 14 },
    education: { primary_or_below: 26, secondary: 36, vocational: 14, university: 24 },
    income: { low: 32, middle: 48, high: 20 },
    urbanization: { urban: 42, suburban: 20, rural: 38 },
  },
  IN_SOU: {
    ethnicity: { indo_aryan: 6, dravidian: 90, tibeto_burman: 1, austroasiatic_other: 3 },
    age: { young: 25, mid: 29, mature: 29, senior: 17 },
    education: { primary_or_below: 20, secondary: 34, vocational: 16, university: 30 },
    income: { low: 28, middle: 50, high: 22 },
    urbanization: { urban: 44, suburban: 22, rural: 34 },
  },
  IN_EAS: {
    ethnicity: { indo_aryan: 80, dravidian: 3, tibeto_burman: 3, austroasiatic_other: 14 },
    age: { young: 35, mid: 29, mature: 24, senior: 12 },
    education: { primary_or_below: 40, secondary: 35, vocational: 10, university: 15 },
    income: { low: 54, middle: 37, high: 9 },
    urbanization: { urban: 22, suburban: 16, rural: 62 },
  },
  IN_CEN: {
    ethnicity: { indo_aryan: 78, dravidian: 3, tibeto_burman: 1, austroasiatic_other: 18 },
    age: { young: 34, mid: 29, mature: 25, senior: 12 },
    education: { primary_or_below: 36, secondary: 36, vocational: 11, university: 17 },
    income: { low: 50, middle: 39, high: 11 },
    urbanization: { urban: 26, suburban: 18, rural: 56 },
  },
  IN_NE: {
    ethnicity: { indo_aryan: 44, dravidian: 2, tibeto_burman: 44, austroasiatic_other: 10 },
    age: { young: 33, mid: 29, mature: 25, senior: 13 },
    education: { primary_or_below: 30, secondary: 38, vocational: 12, university: 20 },
    income: { low: 48, middle: 41, high: 11 },
    urbanization: { urban: 20, suburban: 16, rural: 64 },
  },
};

export default inRegionCensusData2027;
