/**
 * Iran macro-region census profiles for `2027-default`.
 * Every dimension sums to 100.
 */
export interface IRRegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const irRegionCensusData2027: Record<string, IRRegionLayer1> = {
  IR_TEH: {
    ethnicity: {
      persian_central: 62,
      azeri_northwestern: 20,
      khuzestani_gulf: 8,
      khorasan_eastern: 10,
    },
    age: { young: 26, mid: 34, mature: 28, senior: 12 },
    education: { primary_or_below: 12, secondary: 32, vocational: 18, university: 38 },
    income: { low: 22, middle: 46, high: 32 },
    urbanization: { urban: 88, suburban: 9, rural: 3 },
  },
  IR_KHU: {
    ethnicity: {
      persian_central: 22,
      azeri_northwestern: 6,
      khuzestani_gulf: 66,
      khorasan_eastern: 6,
    },
    age: { young: 31, mid: 33, mature: 26, senior: 10 },
    education: { primary_or_below: 20, secondary: 36, vocational: 20, university: 24 },
    income: { low: 34, middle: 48, high: 18 },
    urbanization: { urban: 64, suburban: 18, rural: 18 },
  },
  IR_ISF: {
    ethnicity: {
      persian_central: 74,
      azeri_northwestern: 6,
      khuzestani_gulf: 12,
      khorasan_eastern: 8,
    },
    age: { young: 27, mid: 33, mature: 28, senior: 12 },
    education: { primary_or_below: 14, secondary: 34, vocational: 20, university: 32 },
    income: { low: 26, middle: 50, high: 24 },
    urbanization: { urban: 74, suburban: 14, rural: 12 },
  },
  IR_KHO: {
    ethnicity: {
      persian_central: 26,
      azeri_northwestern: 4,
      khuzestani_gulf: 4,
      khorasan_eastern: 66,
    },
    age: { young: 30, mid: 32, mature: 27, senior: 11 },
    education: { primary_or_below: 22, secondary: 36, vocational: 18, university: 24 },
    income: { low: 36, middle: 48, high: 16 },
    urbanization: { urban: 58, suburban: 18, rural: 24 },
  },
  IR_AZE: {
    ethnicity: {
      persian_central: 18,
      azeri_northwestern: 70,
      khuzestani_gulf: 4,
      khorasan_eastern: 8,
    },
    age: { young: 26, mid: 32, mature: 29, senior: 13 },
    education: { primary_or_below: 18, secondary: 36, vocational: 20, university: 26 },
    income: { low: 30, middle: 50, high: 20 },
    urbanization: { urban: 62, suburban: 18, rural: 20 },
  },
};

export default irRegionCensusData2027;
