type IRCensusRegion1979 = {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
};

/** IR 1979 macro-region census profiles, authored for the 1979 reset. */
export const irRegionCensusData1979: Record<string, IRCensusRegion1979> = {
  IR_TEH: {
    ethnicity: {
      persian_central: 62,
      azeri_northwestern: 20,
      khuzestani_gulf: 8,
      khorasan_eastern: 10,
    },
    age: {
      young: 40,
      mid: 38,
      mature: 19,
      senior: 3,
    },
    education: {
      primary_or_below: 34,
      secondary: 34,
      vocational: 10,
      university: 22,
    },
    income: {
      low: 40,
      middle: 44,
      high: 16,
    },
    urbanization: {
      urban: 76,
      suburban: 11,
      rural: 13,
    },
  },
  IR_KHU: {
    ethnicity: {
      persian_central: 22,
      azeri_northwestern: 6,
      khuzestani_gulf: 66,
      khorasan_eastern: 6,
    },
    age: {
      young: 45,
      mid: 37,
      mature: 17,
      senior: 1,
    },
    education: {
      primary_or_below: 42,
      secondary: 38,
      vocational: 12,
      university: 8,
    },
    income: {
      low: 52,
      middle: 46,
      high: 2,
    },
    urbanization: {
      urban: 52,
      suburban: 20,
      rural: 28,
    },
  },
  IR_ISF: {
    ethnicity: {
      persian_central: 74,
      azeri_northwestern: 6,
      khuzestani_gulf: 12,
      khorasan_eastern: 8,
    },
    age: {
      young: 41,
      mid: 37,
      mature: 19,
      senior: 3,
    },
    education: {
      primary_or_below: 36,
      secondary: 36,
      vocational: 12,
      university: 16,
    },
    income: {
      low: 44,
      middle: 48,
      high: 8,
    },
    urbanization: {
      urban: 62,
      suburban: 16,
      rural: 22,
    },
  },
  IR_KHO: {
    ethnicity: {
      persian_central: 26,
      azeri_northwestern: 4,
      khuzestani_gulf: 4,
      khorasan_eastern: 66,
    },
    age: {
      young: 44,
      mid: 36,
      mature: 18,
      senior: 2,
    },
    education: {
      primary_or_below: 44,
      secondary: 38,
      vocational: 10,
      university: 8,
    },
    income: {
      low: 53,
      middle: 46,
      high: 1,
    },
    urbanization: {
      urban: 46,
      suburban: 20,
      rural: 34,
    },
  },
  IR_AZE: {
    ethnicity: {
      persian_central: 18,
      azeri_northwestern: 70,
      khuzestani_gulf: 4,
      khorasan_eastern: 8,
    },
    age: {
      young: 40,
      mid: 36,
      mature: 20,
      senior: 4,
    },
    education: {
      primary_or_below: 40,
      secondary: 38,
      vocational: 12,
      university: 10,
    },
    income: {
      low: 48,
      middle: 48,
      high: 4,
    },
    urbanization: {
      urban: 50,
      suburban: 20,
      rural: 30,
    },
  },
};

export default irRegionCensusData1979;
