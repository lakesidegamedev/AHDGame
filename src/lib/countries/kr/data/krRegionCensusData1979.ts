type KRCensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** KR 1979 macro-region census profiles, authored for the 1979 reset. */
export const krRegionCensusData1979: Record<string, KRCensusRegion1979> = {
  KR_SEO: {
    ethnicity: {
      capital_metro: 76,
      yeongnam: 8,
      honam: 9,
      chungcheong_other: 7,
    },
    age: {
      young: 36,
      mid: 30,
      mature: 22,
      senior: 12,
    },
    education: {
      primary_or_below: 28,
      secondary: 28,
      vocational: 10,
      university: 34,
    },
    income: {
      low: 38,
      middle: 46,
      high: 16,
    },
    urbanization: {
      urban: 80,
      suburban: 9,
      rural: 11,
    },
  },
  KR_GYE: {
    ethnicity: {
      capital_metro: 68,
      yeongnam: 10,
      honam: 12,
      chungcheong_other: 10,
    },
    age: {
      young: 34,
      mid: 31,
      mature: 25,
      senior: 10,
    },
    education: {
      primary_or_below: 29,
      secondary: 32,
      vocational: 13,
      university: 26,
    },
    income: {
      low: 39,
      middle: 50,
      high: 11,
    },
    urbanization: {
      urban: 46,
      suburban: 34,
      rural: 20,
    },
  },
  KR_BUS: {
    ethnicity: {
      capital_metro: 6,
      yeongnam: 84,
      honam: 4,
      chungcheong_other: 6,
    },
    age: {
      young: 31,
      mid: 26,
      mature: 25,
      senior: 18,
    },
    education: {
      primary_or_below: 34,
      secondary: 36,
      vocational: 14,
      university: 16,
    },
    income: {
      low: 44,
      middle: 50,
      high: 6,
    },
    urbanization: {
      urban: 40,
      suburban: 28,
      rural: 32,
    },
  },
  KR_JEO: {
    ethnicity: {
      capital_metro: 6,
      yeongnam: 4,
      honam: 82,
      chungcheong_other: 8,
    },
    age: {
      young: 31,
      mid: 25,
      mature: 24,
      senior: 20,
    },
    education: {
      primary_or_below: 36,
      secondary: 36,
      vocational: 13,
      university: 15,
    },
    income: {
      low: 48,
      middle: 49,
      high: 3,
    },
    urbanization: {
      urban: 30,
      suburban: 26,
      rural: 44,
    },
  },
  KR_CHU: {
    ethnicity: {
      capital_metro: 10,
      yeongnam: 8,
      honam: 7,
      chungcheong_other: 75,
    },
    age: {
      young: 33,
      mid: 28,
      mature: 24,
      senior: 15,
    },
    education: {
      primary_or_below: 32,
      secondary: 34,
      vocational: 14,
      university: 20,
    },
    income: {
      low: 42,
      middle: 51,
      high: 7,
    },
    urbanization: {
      urban: 34,
      suburban: 30,
      rural: 36,
    },
  },
  KR_GAN: {
    ethnicity: {
      capital_metro: 12,
      yeongnam: 8,
      honam: 4,
      chungcheong_other: 76,
    },
    age: {
      young: 30,
      mid: 24,
      mature: 25,
      senior: 21,
    },
    education: {
      primary_or_below: 36,
      secondary: 38,
      vocational: 13,
      university: 13,
    },
    income: {
      low: 48,
      middle: 50,
      high: 2,
    },
    urbanization: {
      urban: 18,
      suburban: 30,
      rural: 52,
    },
  },
};

export default krRegionCensusData1979;
