/**
 * Argentina macro-region census profiles for `2027-default`.
 * Every dimension sums to 100.
 */
export interface ARRegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const arRegionCensusData2027: Record<string, ARRegionLayer1> = {
  AR_BA: {
    ethnicity: {
      pampa_rioplatense: 68,
      interior_criollo: 10,
      andean_northwest: 8,
      guarani_northeast: 8,
      patagonian_southern: 6,
    },
    age: { young: 22, mid: 29, mature: 31, senior: 18 },
    education: { primary_or_below: 14, secondary: 40, vocational: 18, university: 28 },
    income: { low: 34, middle: 44, high: 22 },
    urbanization: { urban: 88, suburban: 8, rural: 4 },
  },
  AR_COR: {
    ethnicity: {
      pampa_rioplatense: 34,
      interior_criollo: 54,
      andean_northwest: 6,
      guarani_northeast: 2,
      patagonian_southern: 4,
    },
    age: { young: 24, mid: 30, mature: 29, senior: 17 },
    education: { primary_or_below: 14, secondary: 40, vocational: 20, university: 26 },
    income: { low: 30, middle: 48, high: 22 },
    urbanization: { urban: 74, suburban: 16, rural: 10 },
  },
  AR_SFE: {
    ethnicity: {
      pampa_rioplatense: 52,
      interior_criollo: 32,
      andean_northwest: 4,
      guarani_northeast: 8,
      patagonian_southern: 4,
    },
    age: { young: 23, mid: 29, mature: 30, senior: 18 },
    education: { primary_or_below: 16, secondary: 40, vocational: 20, university: 24 },
    income: { low: 32, middle: 48, high: 20 },
    urbanization: { urban: 72, suburban: 16, rural: 12 },
  },
  AR_CUY: {
    ethnicity: {
      pampa_rioplatense: 18,
      interior_criollo: 56,
      andean_northwest: 16,
      guarani_northeast: 2,
      patagonian_southern: 8,
    },
    age: { young: 24, mid: 30, mature: 30, senior: 16 },
    education: { primary_or_below: 18, secondary: 42, vocational: 18, university: 22 },
    income: { low: 36, middle: 46, high: 18 },
    urbanization: { urban: 68, suburban: 18, rural: 14 },
  },
  AR_NOA: {
    ethnicity: {
      pampa_rioplatense: 8,
      interior_criollo: 20,
      andean_northwest: 66,
      guarani_northeast: 4,
      patagonian_southern: 2,
    },
    age: { young: 28, mid: 30, mature: 28, senior: 14 },
    education: { primary_or_below: 22, secondary: 42, vocational: 16, university: 20 },
    income: { low: 46, middle: 40, high: 14 },
    urbanization: { urban: 58, suburban: 22, rural: 20 },
  },
  AR_NEA: {
    ethnicity: {
      pampa_rioplatense: 10,
      interior_criollo: 18,
      andean_northwest: 4,
      guarani_northeast: 66,
      patagonian_southern: 2,
    },
    age: { young: 29, mid: 30, mature: 27, senior: 14 },
    education: { primary_or_below: 24, secondary: 44, vocational: 14, university: 18 },
    income: { low: 50, middle: 38, high: 12 },
    urbanization: { urban: 54, suburban: 22, rural: 24 },
  },
  AR_PAT: {
    ethnicity: {
      pampa_rioplatense: 20,
      interior_criollo: 14,
      andean_northwest: 6,
      guarani_northeast: 4,
      patagonian_southern: 56,
    },
    age: { young: 26, mid: 34, mature: 28, senior: 12 },
    education: { primary_or_below: 12, secondary: 40, vocational: 24, university: 24 },
    income: { low: 22, middle: 48, high: 30 },
    urbanization: { urban: 74, suburban: 16, rural: 10 },
  },
};

export default arRegionCensusData2027;
