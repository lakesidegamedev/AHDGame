type SACensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** SA 1979 macro-region census profiles, authored for the 1979 reset. */
export const saRegionCensusData1979: Record<string, SACensusRegion1979> = {
  SA_RIY: {
    ethnicity: {
      najdi_central: 66,
      hejazi_west: 12,
      eastern_gulf: 10,
      southern_northern: 12,
    },
    age: {
      young: 43,
      mid: 37,
      mature: 19,
      senior: 1,
    },
    education: {
      primary_or_below: 34,
      secondary: 34,
      vocational: 10,
      university: 22,
    },
    income: {
      low: 38,
      middle: 46,
      high: 16,
    },
    urbanization: {
      urban: 74,
      suburban: 12,
      rural: 14,
    },
  },
  SA_MEK: {
    ethnicity: {
      najdi_central: 14,
      hejazi_west: 68,
      eastern_gulf: 6,
      southern_northern: 12,
    },
    age: {
      young: 42,
      mid: 37,
      mature: 20,
      senior: 1,
    },
    education: {
      primary_or_below: 36,
      secondary: 36,
      vocational: 10,
      university: 18,
    },
    income: {
      low: 42,
      middle: 48,
      high: 10,
    },
    urbanization: {
      urban: 68,
      suburban: 15,
      rural: 17,
    },
  },
  SA_EAS: {
    ethnicity: {
      najdi_central: 18,
      hejazi_west: 8,
      eastern_gulf: 66,
      southern_northern: 8,
    },
    age: {
      young: 42,
      mid: 38,
      mature: 19,
      senior: 1,
    },
    education: {
      primary_or_below: 32,
      secondary: 32,
      vocational: 16,
      university: 20,
    },
    income: {
      low: 36,
      middle: 44,
      high: 20,
    },
    urbanization: {
      urban: 66,
      suburban: 16,
      rural: 18,
    },
  },
  SA_MAD: {
    ethnicity: {
      najdi_central: 16,
      hejazi_west: 56,
      eastern_gulf: 6,
      southern_northern: 22,
    },
    age: {
      young: 45,
      mid: 35,
      mature: 19,
      senior: 1,
    },
    education: {
      primary_or_below: 40,
      secondary: 40,
      vocational: 10,
      university: 10,
    },
    income: {
      low: 48,
      middle: 50,
      high: 2,
    },
    urbanization: {
      urban: 50,
      suburban: 22,
      rural: 28,
    },
  },
  SA_NOR: {
    ethnicity: {
      najdi_central: 22,
      hejazi_west: 10,
      eastern_gulf: 8,
      southern_northern: 60,
    },
    age: {
      young: 46,
      mid: 34,
      mature: 19,
      senior: 1,
    },
    education: {
      primary_or_below: 44,
      secondary: 40,
      vocational: 10,
      university: 6,
    },
    income: {
      low: 51,
      middle: 48,
      high: 1,
    },
    urbanization: {
      urban: 36,
      suburban: 26,
      rural: 38,
    },
  },
};

export default saRegionCensusData1979;
