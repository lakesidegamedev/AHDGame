type AUCensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** AU 1979 macro-region census profiles, authored for the 1979 reset. */
export const auRegionCensusData1979: Record<string, AUCensusRegion1979> = {
  AU_NSW: {
    ethnicity: {
      anglo_celtic: 62,
      asian_australian: 22,
      indigenous: 3,
      other_background: 13,
    },
    age: {
      young: 34,
      mid: 31,
      mature: 20,
      senior: 15,
    },
    education: {
      no_certificate: 34,
      high_school: 30,
      vocational: 19,
      university: 17,
    },
    income: {
      low: 40,
      middle: 46,
      high: 14,
    },
    urbanization: {
      urban: 33,
      suburban: 34,
      rural: 33,
    },
  },
  AU_VIC: {
    ethnicity: {
      anglo_celtic: 63,
      asian_australian: 23,
      indigenous: 1,
      other_background: 13,
    },
    age: {
      young: 35,
      mid: 32,
      mature: 19,
      senior: 14,
    },
    education: {
      no_certificate: 33,
      high_school: 29,
      vocational: 19,
      university: 19,
    },
    income: {
      low: 39,
      middle: 47,
      high: 14,
    },
    urbanization: {
      urban: 36,
      suburban: 32,
      rural: 32,
    },
  },
  AU_QLD: {
    ethnicity: {
      anglo_celtic: 72,
      asian_australian: 12,
      indigenous: 5,
      other_background: 11,
    },
    age: {
      young: 34,
      mid: 31,
      mature: 20,
      senior: 15,
    },
    education: {
      no_certificate: 36,
      high_school: 32,
      vocational: 23,
      university: 9,
    },
    income: {
      low: 42,
      middle: 49,
      high: 9,
    },
    urbanization: {
      urban: 18,
      suburban: 36,
      rural: 46,
    },
  },
  AU_WA: {
    ethnicity: {
      anglo_celtic: 68,
      asian_australian: 16,
      indigenous: 4,
      other_background: 12,
    },
    age: {
      young: 35,
      mid: 32,
      mature: 20,
      senior: 13,
    },
    education: {
      no_certificate: 35,
      high_school: 30,
      vocational: 23,
      university: 12,
    },
    income: {
      low: 37,
      middle: 44,
      high: 19,
    },
    urbanization: {
      urban: 26,
      suburban: 38,
      rural: 36,
    },
  },
  AU_SA: {
    ethnicity: {
      anglo_celtic: 72,
      asian_australian: 14,
      indigenous: 3,
      other_background: 11,
    },
    age: {
      young: 33,
      mid: 30,
      mature: 20,
      senior: 17,
    },
    education: {
      no_certificate: 36,
      high_school: 32,
      vocational: 21,
      university: 11,
    },
    income: {
      low: 44,
      middle: 49,
      high: 7,
    },
    urbanization: {
      urban: 22,
      suburban: 38,
      rural: 40,
    },
  },
  AU_TAS: {
    ethnicity: {
      anglo_celtic: 80,
      asian_australian: 7,
      indigenous: 5,
      other_background: 8,
    },
    age: {
      young: 32,
      mid: 28,
      mature: 21,
      senior: 19,
    },
    education: {
      no_certificate: 38,
      high_school: 33,
      vocational: 21,
      university: 8,
    },
    income: {
      low: 48,
      middle: 48,
      high: 4,
    },
    urbanization: {
      urban: 10,
      suburban: 28,
      rural: 62,
    },
  },
  AU_ACT: {
    ethnicity: {
      anglo_celtic: 64,
      asian_australian: 22,
      indigenous: 2,
      other_background: 12,
    },
    age: {
      young: 37,
      mid: 33,
      mature: 18,
      senior: 12,
    },
    education: {
      no_certificate: 29,
      high_school: 22,
      vocational: 15,
      university: 34,
    },
    income: {
      low: 32,
      middle: 40,
      high: 28,
    },
    urbanization: {
      urban: 46,
      suburban: 40,
      rural: 14,
    },
  },
  AU_NT: {
    ethnicity: {
      anglo_celtic: 51,
      asian_australian: 13,
      indigenous: 28,
      other_background: 8,
    },
    age: {
      young: 39,
      mid: 35,
      mature: 19,
      senior: 7,
    },
    education: {
      no_certificate: 41,
      high_school: 31,
      vocational: 20,
      university: 8,
    },
    income: {
      low: 44,
      middle: 42,
      high: 14,
    },
    urbanization: {
      urban: 12,
      suburban: 24,
      rural: 64,
    },
  },
};

export default auRegionCensusData1979;
