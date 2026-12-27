/**
 * South Korea macro-region census profiles for `2027-default`.
 * Every dimension sums to 100.
 */
export interface KRRegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const krRegionCensusData2027: Record<string, KRRegionLayer1> = {
  KR_SEO: {
    ethnicity: { capital_metro: 76, yeongnam: 8, honam: 9, chungcheong_other: 7 },
    age: { young: 22, mid: 26, mature: 31, senior: 21 },
    education: { primary_or_below: 6, secondary: 26, vocational: 18, university: 50 },
    income: { low: 20, middle: 48, high: 32 },
    urbanization: { urban: 92, suburban: 7, rural: 1 },
  },
  KR_GYE: {
    ethnicity: { capital_metro: 68, yeongnam: 10, honam: 12, chungcheong_other: 10 },
    age: { young: 20, mid: 27, mature: 34, senior: 19 },
    education: { primary_or_below: 7, secondary: 30, vocational: 21, university: 42 },
    income: { low: 21, middle: 52, high: 27 },
    urbanization: { urban: 58, suburban: 32, rural: 10 },
  },
  KR_BUS: {
    ethnicity: { capital_metro: 6, yeongnam: 84, honam: 4, chungcheong_other: 6 },
    age: { young: 17, mid: 22, mature: 34, senior: 27 },
    education: { primary_or_below: 12, secondary: 34, vocational: 22, university: 32 },
    income: { low: 26, middle: 52, high: 22 },
    urbanization: { urban: 52, suburban: 26, rural: 22 },
  },
  KR_JEO: {
    ethnicity: { capital_metro: 6, yeongnam: 4, honam: 82, chungcheong_other: 8 },
    age: { young: 17, mid: 21, mature: 33, senior: 29 },
    education: { primary_or_below: 14, secondary: 34, vocational: 21, university: 31 },
    income: { low: 30, middle: 51, high: 19 },
    urbanization: { urban: 42, suburban: 24, rural: 34 },
  },
  KR_CHU: {
    ethnicity: { capital_metro: 10, yeongnam: 8, honam: 7, chungcheong_other: 75 },
    age: { young: 19, mid: 24, mature: 33, senior: 24 },
    education: { primary_or_below: 10, secondary: 32, vocational: 22, university: 36 },
    income: { low: 24, middle: 53, high: 23 },
    urbanization: { urban: 46, suburban: 28, rural: 26 },
  },
  KR_GAN: {
    ethnicity: { capital_metro: 12, yeongnam: 8, honam: 4, chungcheong_other: 76 },
    age: { young: 16, mid: 20, mature: 34, senior: 30 },
    education: { primary_or_below: 14, secondary: 36, vocational: 21, university: 29 },
    income: { low: 30, middle: 52, high: 18 },
    urbanization: { urban: 30, suburban: 28, rural: 42 },
  },
};

export default krRegionCensusData2027;
