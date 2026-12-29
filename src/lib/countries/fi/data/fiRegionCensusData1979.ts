/** FI 1979 regional census profiles for cohort synthesis. */
export const fiRegionCensusData1979: Record<
  string,
  {
    ethnicity: Record<string, number>;
    age: Record<string, number>;
    education: Record<string, number>;
    income: Record<string, number>;
    urbanization: Record<string, number>;
  }
> = {
  FI_UUS: {
    ethnicity: {
      finnish: 77,
      minority: 7,
      other: 16,
    },
    age: {
      young: 31,
      mid: 31,
      mature: 18,
      senior: 20,
    },
    education: {
      primary_or_below: 32,
      secondary: 30,
      vocational: 15,
      university: 23,
    },
    income: {
      low: 35,
      middle: 50,
      high: 15,
    },
    urbanization: {
      urban: 76,
      suburban: 12,
      rural: 12,
    },
  },
  FI_SW: {
    ethnicity: {
      finnish: 87,
      minority: 6,
      other: 7,
    },
    age: {
      young: 29,
      mid: 29,
      mature: 19,
      senior: 23,
    },
    education: {
      primary_or_below: 38,
      secondary: 33,
      vocational: 18,
      university: 11,
    },
    income: {
      low: 41,
      middle: 54,
      high: 5,
    },
    urbanization: {
      urban: 51,
      suburban: 18,
      rural: 31,
    },
  },
  FI_HAM: {
    ethnicity: {
      finnish: 93,
      minority: 2,
      other: 5,
    },
    age: {
      young: 29,
      mid: 29,
      mature: 19,
      senior: 23,
    },
    education: {
      primary_or_below: 39,
      secondary: 34,
      vocational: 19,
      university: 8,
    },
    income: {
      low: 43,
      middle: 55,
      high: 2,
    },
    urbanization: {
      urban: 48,
      suburban: 18,
      rural: 34,
    },
  },
  FI_EAS: {
    ethnicity: {
      finnish: 95,
      minority: 1,
      other: 4,
    },
    age: {
      young: 26,
      mid: 26,
      mature: 19,
      senior: 29,
    },
    education: {
      primary_or_below: 43,
      secondary: 36,
      vocational: 19,
      university: 2,
    },
    income: {
      low: 49,
      middle: 50,
      high: 1,
    },
    urbanization: {
      urban: 36,
      suburban: 16,
      rural: 48,
    },
  },
  FI_OST: {
    ethnicity: {
      finnish: 90,
      minority: 7,
      other: 3,
    },
    age: {
      young: 29,
      mid: 28,
      mature: 19,
      senior: 24,
    },
    education: {
      primary_or_below: 42,
      secondary: 35,
      vocational: 19,
      university: 4,
    },
    income: {
      low: 46,
      middle: 53,
      high: 1,
    },
    urbanization: {
      urban: 36,
      suburban: 16,
      rural: 48,
    },
  },
  FI_LAP: {
    ethnicity: {
      finnish: 91,
      minority: 4,
      other: 5,
    },
    age: {
      young: 27,
      mid: 27,
      mature: 18,
      senior: 28,
    },
    education: {
      primary_or_below: 42,
      secondary: 35,
      vocational: 19,
      university: 4,
    },
    income: {
      low: 47,
      middle: 52,
      high: 1,
    },
    urbanization: {
      urban: 35,
      suburban: 15,
      rural: 50,
    },
  },
};

export default fiRegionCensusData1979;
