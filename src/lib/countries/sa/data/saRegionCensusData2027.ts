/**
 * Saudi Arabia macro-region census profiles for `2027-default`.
 * Every dimension sums to 100.
 */
export interface SARegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const saRegionCensusData2027: Record<string, SARegionLayer1> = {
  SA_RIY: {
    ethnicity: { najdi_central: 66, hejazi_west: 12, eastern_gulf: 10, southern_northern: 12 },
    age: { young: 30, mid: 34, mature: 28, senior: 8 },
    education: { primary_or_below: 12, secondary: 32, vocational: 18, university: 38 },
    income: { low: 20, middle: 48, high: 32 },
    urbanization: { urban: 86, suburban: 10, rural: 4 },
  },
  SA_MEK: {
    ethnicity: { najdi_central: 14, hejazi_west: 68, eastern_gulf: 6, southern_northern: 12 },
    age: { young: 28, mid: 33, mature: 29, senior: 10 },
    education: { primary_or_below: 14, secondary: 34, vocational: 18, university: 34 },
    income: { low: 24, middle: 50, high: 26 },
    urbanization: { urban: 80, suburban: 13, rural: 7 },
  },
  SA_EAS: {
    ethnicity: { najdi_central: 18, hejazi_west: 8, eastern_gulf: 66, southern_northern: 8 },
    age: { young: 29, mid: 35, mature: 28, senior: 8 },
    education: { primary_or_below: 10, secondary: 30, vocational: 24, university: 36 },
    income: { low: 18, middle: 46, high: 36 },
    urbanization: { urban: 78, suburban: 14, rural: 8 },
  },
  SA_MAD: {
    ethnicity: { najdi_central: 16, hejazi_west: 56, eastern_gulf: 6, southern_northern: 22 },
    age: { young: 31, mid: 31, mature: 28, senior: 10 },
    education: { primary_or_below: 18, secondary: 38, vocational: 18, university: 26 },
    income: { low: 30, middle: 52, high: 18 },
    urbanization: { urban: 62, suburban: 20, rural: 18 },
  },
  SA_NOR: {
    ethnicity: { najdi_central: 22, hejazi_west: 10, eastern_gulf: 8, southern_northern: 60 },
    age: { young: 32, mid: 30, mature: 28, senior: 10 },
    education: { primary_or_below: 22, secondary: 38, vocational: 18, university: 22 },
    income: { low: 34, middle: 50, high: 16 },
    urbanization: { urban: 48, suburban: 24, rural: 28 },
  },
};

export default saRegionCensusData2027;
