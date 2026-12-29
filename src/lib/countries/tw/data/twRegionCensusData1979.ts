type TWCensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** TW 1979 macro-region census profiles, authored for the 1979 reset. */
export const twRegionCensusData1979: Record<string, TWCensusRegion1979> = {
  TW_NOR: {
    ethnicity: {
      hoklo: 62,
      hakka: 14,
      mainland_origin: 21,
      indigenous_other: 3,
    },
    age: {
      young: 33,
      mid: 29,
      mature: 25,
      senior: 13,
    },
    education: {
      primary_or_below: 29,
      secondary: 26,
      vocational: 12,
      university: 33,
    },
    income: {
      low: 35,
      middle: 46,
      high: 19,
    },
    urbanization: {
      urban: 62,
      suburban: 24,
      rural: 14,
    },
  },
  TW_CEN: {
    ethnicity: {
      hoklo: 70,
      hakka: 16,
      mainland_origin: 10,
      indigenous_other: 4,
    },
    age: {
      young: 33,
      mid: 28,
      mature: 25,
      senior: 14,
    },
    education: {
      primary_or_below: 33,
      secondary: 32,
      vocational: 16,
      university: 19,
    },
    income: {
      low: 43,
      middle: 50,
      high: 7,
    },
    urbanization: {
      urban: 34,
      suburban: 36,
      rural: 30,
    },
  },
  TW_SOU: {
    ethnicity: {
      hoklo: 78,
      hakka: 9,
      mainland_origin: 10,
      indigenous_other: 3,
    },
    age: {
      young: 32,
      mid: 27,
      mature: 25,
      senior: 16,
    },
    education: {
      primary_or_below: 34,
      secondary: 32,
      vocational: 15,
      university: 19,
    },
    income: {
      low: 45,
      middle: 49,
      high: 6,
    },
    urbanization: {
      urban: 36,
      suburban: 34,
      rural: 30,
    },
  },
  TW_EAS: {
    ethnicity: {
      hoklo: 44,
      hakka: 18,
      mainland_origin: 12,
      indigenous_other: 26,
    },
    age: {
      young: 31,
      mid: 26,
      mature: 25,
      senior: 18,
    },
    education: {
      primary_or_below: 37,
      secondary: 36,
      vocational: 15,
      university: 12,
    },
    income: {
      low: 51,
      middle: 48,
      high: 1,
    },
    urbanization: {
      urban: 10,
      suburban: 32,
      rural: 58,
    },
  },
  TW_OFF: {
    ethnicity: {
      hoklo: 76,
      hakka: 4,
      mainland_origin: 16,
      indigenous_other: 4,
    },
    age: {
      young: 32,
      mid: 27,
      mature: 25,
      senior: 16,
    },
    education: {
      primary_or_below: 36,
      secondary: 35,
      vocational: 14,
      university: 15,
    },
    income: {
      low: 48,
      middle: 49,
      high: 3,
    },
    urbanization: {
      urban: 6,
      suburban: 36,
      rural: 58,
    },
  },
};

export default twRegionCensusData1979;
