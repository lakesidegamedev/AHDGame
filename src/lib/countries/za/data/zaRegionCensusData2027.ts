/**
 * South Africa macro-region census profiles for `2027-default`.
 * Every dimension sums to 100.
 */
export interface ZARegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const zaRegionCensusData2027: Record<string, ZARegionLayer1> = {
  ZA_GAU: {
    ethnicity: {
      gauteng_metro: 54,
      zulu_kzn: 14,
      cape_diverse: 6,
      xhosa_eastern: 8,
      northern_interior: 18,
    },
    age: { young: 28, mid: 34, mature: 28, senior: 10 },
    education: { primary_or_below: 12, secondary: 40, vocational: 18, university: 30 },
    income: { low: 34, middle: 42, high: 24 },
    urbanization: { urban: 84, suburban: 12, rural: 4 },
  },
  ZA_WCP: {
    ethnicity: {
      gauteng_metro: 8,
      zulu_kzn: 4,
      cape_diverse: 62,
      xhosa_eastern: 20,
      northern_interior: 6,
    },
    age: { young: 26, mid: 31, mature: 29, senior: 14 },
    education: { primary_or_below: 14, secondary: 38, vocational: 18, university: 30 },
    income: { low: 28, middle: 44, high: 28 },
    urbanization: { urban: 76, suburban: 16, rural: 8 },
  },
  ZA_KZN: {
    ethnicity: {
      gauteng_metro: 6,
      zulu_kzn: 74,
      cape_diverse: 6,
      xhosa_eastern: 6,
      northern_interior: 8,
    },
    age: { young: 32, mid: 30, mature: 26, senior: 12 },
    education: { primary_or_below: 22, secondary: 44, vocational: 16, university: 18 },
    income: { low: 48, middle: 38, high: 14 },
    urbanization: { urban: 42, suburban: 20, rural: 38 },
  },
  ZA_ECP: {
    ethnicity: {
      gauteng_metro: 4,
      zulu_kzn: 4,
      cape_diverse: 18,
      xhosa_eastern: 68,
      northern_interior: 6,
    },
    age: { young: 33, mid: 28, mature: 25, senior: 14 },
    education: { primary_or_below: 24, secondary: 44, vocational: 14, university: 18 },
    income: { low: 52, middle: 36, high: 12 },
    urbanization: { urban: 40, suburban: 20, rural: 40 },
  },
  ZA_NOR: {
    ethnicity: {
      gauteng_metro: 10,
      zulu_kzn: 8,
      cape_diverse: 4,
      xhosa_eastern: 6,
      northern_interior: 72,
    },
    age: { young: 34, mid: 29, mature: 25, senior: 12 },
    education: { primary_or_below: 24, secondary: 44, vocational: 16, university: 16 },
    income: { low: 52, middle: 36, high: 12 },
    urbanization: { urban: 36, suburban: 22, rural: 42 },
  },
};

export default zaRegionCensusData2027;
