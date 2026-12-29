type INCensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** IN 1979 macro-region census profiles, authored for the 1979 reset. */
export const inRegionCensusData1979: Record<string, INCensusRegion1979> = {
  IN_NOR: {
    ethnicity: {
      indo_aryan: 92,
      dravidian: 2,
      tibeto_burman: 2,
      austroasiatic_other: 4,
    },
    age: {
      young: 48,
      mid: 33,
      mature: 16,
      senior: 3,
    },
    education: {
      primary_or_below: 56,
      secondary: 38,
      vocational: 3,
      university: 3,
    },
    income: {
      low: 61,
      middle: 38,
      high: 1,
    },
    urbanization: {
      urban: 16,
      suburban: 20,
      rural: 64,
    },
  },
  IN_WES: {
    ethnicity: {
      indo_aryan: 88,
      dravidian: 5,
      tibeto_burman: 1,
      austroasiatic_other: 6,
    },
    age: {
      young: 43,
      mid: 34,
      mature: 18,
      senior: 5,
    },
    education: {
      primary_or_below: 48,
      secondary: 38,
      vocational: 6,
      university: 8,
    },
    income: {
      low: 50,
      middle: 46,
      high: 4,
    },
    urbanization: {
      urban: 30,
      suburban: 22,
      rural: 48,
    },
  },
  IN_SOU: {
    ethnicity: {
      indo_aryan: 6,
      dravidian: 90,
      tibeto_burman: 1,
      austroasiatic_other: 3,
    },
    age: {
      young: 39,
      mid: 33,
      mature: 20,
      senior: 8,
    },
    education: {
      primary_or_below: 42,
      secondary: 36,
      vocational: 8,
      university: 14,
    },
    income: {
      low: 46,
      middle: 48,
      high: 6,
    },
    urbanization: {
      urban: 32,
      suburban: 24,
      rural: 44,
    },
  },
  IN_EAS: {
    ethnicity: {
      indo_aryan: 80,
      dravidian: 3,
      tibeto_burman: 3,
      austroasiatic_other: 14,
    },
    age: {
      young: 49,
      mid: 33,
      mature: 15,
      senior: 3,
    },
    education: {
      primary_or_below: 61,
      secondary: 36,
      vocational: 2,
      university: 1,
    },
    income: {
      low: 67,
      middle: 32,
      high: 1,
    },
    urbanization: {
      urban: 10,
      suburban: 18,
      rural: 72,
    },
  },
  IN_CEN: {
    ethnicity: {
      indo_aryan: 78,
      dravidian: 3,
      tibeto_burman: 1,
      austroasiatic_other: 18,
    },
    age: {
      young: 48,
      mid: 33,
      mature: 16,
      senior: 3,
    },
    education: {
      primary_or_below: 58,
      secondary: 38,
      vocational: 3,
      university: 1,
    },
    income: {
      low: 64,
      middle: 35,
      high: 1,
    },
    urbanization: {
      urban: 14,
      suburban: 20,
      rural: 66,
    },
  },
  IN_NE: {
    ethnicity: {
      indo_aryan: 44,
      dravidian: 2,
      tibeto_burman: 44,
      austroasiatic_other: 10,
    },
    age: {
      young: 47,
      mid: 33,
      mature: 16,
      senior: 4,
    },
    education: {
      primary_or_below: 52,
      secondary: 40,
      vocational: 4,
      university: 4,
    },
    income: {
      low: 62,
      middle: 37,
      high: 1,
    },
    urbanization: {
      urban: 8,
      suburban: 18,
      rural: 74,
    },
  },
};

export default inRegionCensusData1979;
