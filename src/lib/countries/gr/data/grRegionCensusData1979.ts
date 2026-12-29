/** GR 1979 regional census profiles for cohort synthesis. */
export const grRegionCensusData1979: Record<
  string,
  {
    ethnicity: Record<string, number>;
    age: Record<string, number>;
    education: Record<string, number>;
    income: Record<string, number>;
    urbanization: Record<string, number>;
  }
> = {
  GR_ATT: {
    ethnicity: {
      greek: 87,
      minority: 3,
      other: 10,
    },
    age: {
      young: 27,
      mid: 29,
      mature: 19,
      senior: 25,
    },
    education: {
      primary_or_below: 36,
      secondary: 33,
      vocational: 12,
      university: 19,
    },
    income: {
      low: 42,
      middle: 53,
      high: 5,
    },
    urbanization: {
      urban: 79,
      suburban: 9,
      rural: 12,
    },
  },
  GR_MAC: {
    ethnicity: {
      greek: 88,
      minority: 6,
      other: 6,
    },
    age: {
      young: 27,
      mid: 28,
      mature: 19,
      senior: 26,
    },
    education: {
      primary_or_below: 43,
      secondary: 35,
      vocational: 13,
      university: 9,
    },
    income: {
      low: 48,
      middle: 51,
      high: 1,
    },
    urbanization: {
      urban: 46,
      suburban: 15,
      rural: 39,
    },
  },
  GR_THE: {
    ethnicity: {
      greek: 92,
      minority: 2,
      other: 6,
    },
    age: {
      young: 27,
      mid: 28,
      mature: 19,
      senior: 26,
    },
    education: {
      primary_or_below: 47,
      secondary: 36,
      vocational: 13,
      university: 4,
    },
    income: {
      low: 50,
      middle: 49,
      high: 1,
    },
    urbanization: {
      urban: 38,
      suburban: 15,
      rural: 47,
    },
  },
  GR_EPC: {
    ethnicity: {
      greek: 92,
      minority: 2,
      other: 6,
    },
    age: {
      young: 25,
      mid: 27,
      mature: 19,
      senior: 29,
    },
    education: {
      primary_or_below: 49,
      secondary: 36,
      vocational: 13,
      university: 2,
    },
    income: {
      low: 52,
      middle: 47,
      high: 1,
    },
    urbanization: {
      urban: 32,
      suburban: 14,
      rural: 54,
    },
  },
  GR_PEL: {
    ethnicity: {
      greek: 93,
      minority: 1,
      other: 6,
    },
    age: {
      young: 25,
      mid: 27,
      mature: 19,
      senior: 29,
    },
    education: {
      primary_or_below: 49,
      secondary: 37,
      vocational: 13,
      university: 1,
    },
    income: {
      low: 53,
      middle: 46,
      high: 1,
    },
    urbanization: {
      urban: 34,
      suburban: 14,
      rural: 52,
    },
  },
  GR_ISL: {
    ethnicity: {
      greek: 90,
      minority: 2,
      other: 8,
    },
    age: {
      young: 26,
      mid: 28,
      mature: 19,
      senior: 27,
    },
    education: {
      primary_or_below: 46,
      secondary: 35,
      vocational: 13,
      university: 6,
    },
    income: {
      low: 50,
      middle: 49,
      high: 1,
    },
    urbanization: {
      urban: 40,
      suburban: 16,
      rural: 44,
    },
  },
};

export default grRegionCensusData1979;
