type ZACensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** ZA 1979 macro-region census profiles, authored for the 1979 reset. */
export const zaRegionCensusData1979: Record<string, ZACensusRegion1979> = {
  ZA_GAU: {
    ethnicity: {
      gauteng_metro: 54,
      zulu_kzn: 14,
      cape_diverse: 6,
      xhosa_eastern: 8,
      northern_interior: 18,
    },
    age: {
      young: 42,
      mid: 38,
      mature: 19,
      senior: 1,
    },
    education: {
      primary_or_below: 34,
      secondary: 42,
      vocational: 10,
      university: 14,
    },
    income: {
      low: 52,
      middle: 40,
      high: 8,
    },
    urbanization: {
      urban: 72,
      suburban: 14,
      rural: 14,
    },
  },
  ZA_WCP: {
    ethnicity: {
      gauteng_metro: 8,
      zulu_kzn: 4,
      cape_diverse: 62,
      xhosa_eastern: 20,
      northern_interior: 6,
    },
    age: {
      young: 40,
      mid: 35,
      mature: 20,
      senior: 5,
    },
    education: {
      primary_or_below: 36,
      secondary: 40,
      vocational: 10,
      university: 14,
    },
    income: {
      low: 46,
      middle: 42,
      high: 12,
    },
    urbanization: {
      urban: 64,
      suburban: 18,
      rural: 18,
    },
  },
  ZA_KZN: {
    ethnicity: {
      gauteng_metro: 6,
      zulu_kzn: 74,
      cape_diverse: 6,
      xhosa_eastern: 6,
      northern_interior: 8,
    },
    age: {
      young: 46,
      mid: 34,
      mature: 17,
      senior: 3,
    },
    education: {
      primary_or_below: 44,
      secondary: 46,
      vocational: 8,
      university: 2,
    },
    income: {
      low: 64,
      middle: 35,
      high: 1,
    },
    urbanization: {
      urban: 30,
      suburban: 22,
      rural: 48,
    },
  },
  ZA_ECP: {
    ethnicity: {
      gauteng_metro: 4,
      zulu_kzn: 4,
      cape_diverse: 18,
      xhosa_eastern: 68,
      northern_interior: 6,
    },
    age: {
      young: 47,
      mid: 32,
      mature: 16,
      senior: 5,
    },
    education: {
      primary_or_below: 46,
      secondary: 46,
      vocational: 6,
      university: 2,
    },
    income: {
      low: 67,
      middle: 32,
      high: 1,
    },
    urbanization: {
      urban: 28,
      suburban: 22,
      rural: 50,
    },
  },
  ZA_NOR: {
    ethnicity: {
      gauteng_metro: 10,
      zulu_kzn: 8,
      cape_diverse: 4,
      xhosa_eastern: 6,
      northern_interior: 72,
    },
    age: {
      young: 48,
      mid: 33,
      mature: 16,
      senior: 3,
    },
    education: {
      primary_or_below: 46,
      secondary: 45,
      vocational: 8,
      university: 1,
    },
    income: {
      low: 67,
      middle: 32,
      high: 1,
    },
    urbanization: {
      urban: 24,
      suburban: 24,
      rural: 52,
    },
  },
};

export default zaRegionCensusData1979;
