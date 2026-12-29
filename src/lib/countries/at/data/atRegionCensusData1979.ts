/** AT 1979 regional census profiles for cohort synthesis. */
export const atRegionCensusData1979: Record<
  string,
  {
    ethnicity: Record<string, number>;
    age: Record<string, number>;
    education: Record<string, number>;
    income: Record<string, number>;
    urbanization: Record<string, number>;
  }
> = {
  AT_VIE: {
    ethnicity: {
      austrian: 74,
      minority: 4,
      other: 22,
    },
    age: {
      young: 30,
      mid: 31,
      mature: 18,
      senior: 21,
    },
    education: {
      primary_or_below: 36,
      secondary: 30,
      vocational: 15,
      university: 19,
    },
    income: {
      low: 38,
      middle: 53,
      high: 9,
    },
    urbanization: {
      urban: 84,
      suburban: 5,
      rural: 11,
    },
  },
  AT_NOE: {
    ethnicity: {
      austrian: 88,
      minority: 3,
      other: 9,
    },
    age: {
      young: 29,
      mid: 29,
      mature: 19,
      senior: 23,
    },
    education: {
      primary_or_below: 38,
      secondary: 35,
      vocational: 21,
      university: 6,
    },
    income: {
      low: 40,
      middle: 57,
      high: 3,
    },
    urbanization: {
      urban: 20,
      suburban: 28,
      rural: 52,
    },
  },
  AT_OOE: {
    ethnicity: {
      austrian: 88,
      minority: 2,
      other: 10,
    },
    age: {
      young: 30,
      mid: 29,
      mature: 19,
      senior: 22,
    },
    education: {
      primary_or_below: 38,
      secondary: 35,
      vocational: 21,
      university: 6,
    },
    income: {
      low: 39,
      middle: 57,
      high: 4,
    },
    urbanization: {
      urban: 31,
      suburban: 23,
      rural: 46,
    },
  },
  AT_STK: {
    ethnicity: {
      austrian: 88,
      minority: 4,
      other: 8,
    },
    age: {
      young: 29,
      mid: 29,
      mature: 19,
      senior: 23,
    },
    education: {
      primary_or_below: 39,
      secondary: 35,
      vocational: 20,
      university: 6,
    },
    income: {
      low: 42,
      middle: 56,
      high: 2,
    },
    urbanization: {
      urban: 29,
      suburban: 21,
      rural: 50,
    },
  },
  AT_TYR: {
    ethnicity: {
      austrian: 84,
      minority: 3,
      other: 13,
    },
    age: {
      young: 30,
      mid: 30,
      mature: 19,
      senior: 21,
    },
    education: {
      primary_or_below: 37,
      secondary: 34,
      vocational: 20,
      university: 9,
    },
    income: {
      low: 37,
      middle: 56,
      high: 7,
    },
    urbanization: {
      urban: 28,
      suburban: 21,
      rural: 51,
    },
  },
};

export default atRegionCensusData1979;
