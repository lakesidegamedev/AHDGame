type MXCensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** MX 1979 macro-region census profiles, authored for the 1979 reset. */
export const mxRegionCensusData1979: Record<string, MXCensusRegion1979> = {
  MX_CEN: {
    ethnicity: {
      central_mestizo: 64,
      northern_border: 8,
      bajio_western: 12,
      indigenous_southern: 16,
    },
    age: {
      young: 40,
      mid: 34,
      mature: 21,
      senior: 5,
    },
    education: {
      primary_or_below: 38,
      secondary: 38,
      vocational: 10,
      university: 14,
    },
    income: {
      low: 48,
      middle: 44,
      high: 8,
    },
    urbanization: {
      urban: 64,
      suburban: 18,
      rural: 18,
    },
  },
  MX_NOR: {
    ethnicity: {
      central_mestizo: 18,
      northern_border: 66,
      bajio_western: 12,
      indigenous_southern: 4,
    },
    age: {
      young: 41,
      mid: 35,
      mature: 20,
      senior: 4,
    },
    education: {
      primary_or_below: 36,
      secondary: 38,
      vocational: 14,
      university: 12,
    },
    income: {
      low: 40,
      middle: 48,
      high: 12,
    },
    urbanization: {
      urban: 60,
      suburban: 20,
      rural: 20,
    },
  },
  MX_OCC: {
    ethnicity: {
      central_mestizo: 22,
      northern_border: 12,
      bajio_western: 58,
      indigenous_southern: 8,
    },
    age: {
      young: 41,
      mid: 33,
      mature: 20,
      senior: 6,
    },
    education: {
      primary_or_below: 42,
      secondary: 40,
      vocational: 10,
      university: 8,
    },
    income: {
      low: 50,
      middle: 46,
      high: 4,
    },
    urbanization: {
      urban: 48,
      suburban: 24,
      rural: 28,
    },
  },
  MX_SUR: {
    ethnicity: {
      central_mestizo: 24,
      northern_border: 4,
      bajio_western: 8,
      indigenous_southern: 64,
    },
    age: {
      young: 44,
      mid: 32,
      mature: 19,
      senior: 5,
    },
    education: {
      primary_or_below: 53,
      secondary: 40,
      vocational: 6,
      university: 1,
    },
    income: {
      low: 65,
      middle: 34,
      high: 1,
    },
    urbanization: {
      urban: 26,
      suburban: 24,
      rural: 50,
    },
  },
  MX_PEN: {
    ethnicity: {
      central_mestizo: 34,
      northern_border: 6,
      bajio_western: 10,
      indigenous_southern: 50,
    },
    age: {
      young: 42,
      mid: 34,
      mature: 20,
      senior: 4,
    },
    education: {
      primary_or_below: 46,
      secondary: 40,
      vocational: 8,
      university: 6,
    },
    income: {
      low: 57,
      middle: 42,
      high: 1,
    },
    urbanization: {
      urban: 40,
      suburban: 24,
      rural: 36,
    },
  },
};

export default mxRegionCensusData1979;
