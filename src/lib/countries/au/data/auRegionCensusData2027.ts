/**
 * Australia state/territory census profiles for `2027-default` (continuity calibration).
 * Every dimension sums to 100.
 */
export interface AURegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const auRegionCensusData2027: Record<string, AURegionLayer1> = {
  AU_NSW: {
    ethnicity: { anglo_celtic: 62, asian_australian: 22, indigenous: 3, other_background: 13 },
    age: { young: 20, mid: 27, mature: 29, senior: 24 },
    education: { no_certificate: 12, high_school: 28, vocational: 27, university: 33 },
    income: { low: 22, middle: 48, high: 30 },
    urbanization: { urban: 45, suburban: 32, rural: 23 },
  },
  AU_VIC: {
    ethnicity: { anglo_celtic: 63, asian_australian: 23, indigenous: 1, other_background: 13 },
    age: { young: 21, mid: 28, mature: 28, senior: 23 },
    education: { no_certificate: 11, high_school: 27, vocational: 27, university: 35 },
    income: { low: 21, middle: 49, high: 30 },
    urbanization: { urban: 48, suburban: 30, rural: 22 },
  },
  AU_QLD: {
    ethnicity: { anglo_celtic: 72, asian_australian: 12, indigenous: 5, other_background: 11 },
    age: { young: 20, mid: 27, mature: 29, senior: 24 },
    education: { no_certificate: 14, high_school: 30, vocational: 31, university: 25 },
    income: { low: 24, middle: 51, high: 25 },
    urbanization: { urban: 30, suburban: 34, rural: 36 },
  },
  AU_WA: {
    ethnicity: { anglo_celtic: 68, asian_australian: 16, indigenous: 4, other_background: 12 },
    age: { young: 21, mid: 28, mature: 29, senior: 22 },
    education: { no_certificate: 13, high_school: 28, vocational: 31, university: 28 },
    income: { low: 19, middle: 46, high: 35 },
    urbanization: { urban: 38, suburban: 36, rural: 26 },
  },
  AU_SA: {
    ethnicity: { anglo_celtic: 72, asian_australian: 14, indigenous: 3, other_background: 11 },
    age: { young: 19, mid: 26, mature: 29, senior: 26 },
    education: { no_certificate: 14, high_school: 30, vocational: 29, university: 27 },
    income: { low: 26, middle: 51, high: 23 },
    urbanization: { urban: 34, suburban: 36, rural: 30 },
  },
  AU_TAS: {
    ethnicity: { anglo_celtic: 80, asian_australian: 7, indigenous: 5, other_background: 8 },
    age: { young: 18, mid: 24, mature: 30, senior: 28 },
    education: { no_certificate: 16, high_school: 31, vocational: 29, university: 24 },
    income: { low: 30, middle: 50, high: 20 },
    urbanization: { urban: 22, suburban: 26, rural: 52 },
  },
  AU_ACT: {
    ethnicity: { anglo_celtic: 64, asian_australian: 22, indigenous: 2, other_background: 12 },
    age: { young: 23, mid: 29, mature: 27, senior: 21 },
    education: { no_certificate: 7, high_school: 20, vocational: 23, university: 50 },
    income: { low: 14, middle: 42, high: 44 },
    urbanization: { urban: 58, suburban: 38, rural: 4 },
  },
  AU_NT: {
    ethnicity: { anglo_celtic: 51, asian_australian: 13, indigenous: 28, other_background: 8 },
    age: { young: 25, mid: 31, mature: 28, senior: 16 },
    education: { no_certificate: 19, high_school: 29, vocational: 28, university: 24 },
    income: { low: 26, middle: 44, high: 30 },
    urbanization: { urban: 24, suburban: 22, rural: 54 },
  },
};

export default auRegionCensusData2027;
