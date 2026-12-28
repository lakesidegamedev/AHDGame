/**
 * Mexico macro-region census profiles for `2027-default`.
 * Every dimension sums to 100.
 */
export interface MXRegionLayer1 {
  ethnicity: Record<string, number>;
  age: Record<string, number>;
  education: Record<string, number>;
  income: Record<string, number>;
  urbanization: Record<string, number>;
}

export const mxRegionCensusData2027: Record<string, MXRegionLayer1> = {
  MX_CEN: {
    ethnicity: {
      central_mestizo: 64,
      northern_border: 8,
      bajio_western: 12,
      indigenous_southern: 16,
    },
    age: { young: 26, mid: 30, mature: 30, senior: 14 },
    education: { primary_or_below: 16, secondary: 36, vocational: 18, university: 30 },
    income: { low: 30, middle: 46, high: 24 },
    urbanization: { urban: 76, suburban: 16, rural: 8 },
  },
  MX_NOR: {
    ethnicity: {
      central_mestizo: 18,
      northern_border: 66,
      bajio_western: 12,
      indigenous_southern: 4,
    },
    age: { young: 27, mid: 31, mature: 29, senior: 13 },
    education: { primary_or_below: 14, secondary: 36, vocational: 22, university: 28 },
    income: { low: 22, middle: 50, high: 28 },
    urbanization: { urban: 72, suburban: 18, rural: 10 },
  },
  MX_OCC: {
    ethnicity: {
      central_mestizo: 22,
      northern_border: 12,
      bajio_western: 58,
      indigenous_southern: 8,
    },
    age: { young: 27, mid: 29, mature: 29, senior: 15 },
    education: { primary_or_below: 20, secondary: 38, vocational: 18, university: 24 },
    income: { low: 32, middle: 48, high: 20 },
    urbanization: { urban: 60, suburban: 22, rural: 18 },
  },
  MX_SUR: {
    ethnicity: {
      central_mestizo: 24,
      northern_border: 4,
      bajio_western: 8,
      indigenous_southern: 64,
    },
    age: { young: 30, mid: 28, mature: 28, senior: 14 },
    education: { primary_or_below: 32, secondary: 38, vocational: 14, university: 16 },
    income: { low: 52, middle: 38, high: 10 },
    urbanization: { urban: 38, suburban: 22, rural: 40 },
  },
  MX_PEN: {
    ethnicity: {
      central_mestizo: 34,
      northern_border: 6,
      bajio_western: 10,
      indigenous_southern: 50,
    },
    age: { young: 28, mid: 30, mature: 29, senior: 13 },
    education: { primary_or_below: 24, secondary: 38, vocational: 16, university: 22 },
    income: { low: 40, middle: 44, high: 16 },
    urbanization: { urban: 52, suburban: 22, rural: 26 },
  },
};

export default mxRegionCensusData2027;
