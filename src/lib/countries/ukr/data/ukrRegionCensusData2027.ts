/**
 * Ukraine region census profiles for the 2027-default preset.
 *
 * Wartime continuity calibration from the 2001 census structure adjusted for
 * 2022-2026 displacement, ageing and westward movement: Ukrainian identity has
 * strengthened nationwide while the Donbas and southern coast retain larger
 * Russian-speaking shares. Every dimension sums to 100. Gameplay estimates,
 * not an official 2027 census.
 */
export const ukrRegionCensusData2027 = {
  UKR_KYI: {
    ethnicity: { ukrainian: 86, russian: 8, other: 6 },
    age: { young: 19, mid: 28, mature: 27, senior: 26 },
    education: { primary_or_below: 8, secondary: 28, vocational: 20, university: 44 },
    income: { low: 24, middle: 54, high: 22 },
    urbanization: { urban: 76, suburban: 12, rural: 12 },
  },
  UKR_WES: {
    ethnicity: { ukrainian: 91, russian: 3, other: 6 },
    age: { young: 19, mid: 28, mature: 27, senior: 26 },
    education: { primary_or_below: 9, secondary: 31, vocational: 24, university: 36 },
    income: { low: 28, middle: 55, high: 17 },
    urbanization: { urban: 56, suburban: 13, rural: 31 },
  },
  UKR_POD: {
    ethnicity: { ukrainian: 90, russian: 5, other: 5 },
    age: { young: 16, mid: 25, mature: 27, senior: 32 },
    education: { primary_or_below: 12, secondary: 34, vocational: 27, university: 27 },
    income: { low: 36, middle: 53, high: 11 },
    urbanization: { urban: 50, suburban: 12, rural: 38 },
  },
  UKR_DON: {
    ethnicity: { ukrainian: 72, russian: 23, other: 5 },
    age: { young: 14, mid: 24, mature: 28, senior: 34 },
    education: { primary_or_below: 15, secondary: 37, vocational: 30, university: 18 },
    income: { low: 46, middle: 45, high: 9 },
    urbanization: { urban: 79, suburban: 9, rural: 12 },
  },
  UKR_DNI: {
    ethnicity: { ukrainian: 78, russian: 17, other: 5 },
    age: { young: 16, mid: 26, mature: 28, senior: 30 },
    education: { primary_or_below: 12, secondary: 34, vocational: 28, university: 26 },
    income: { low: 35, middle: 51, high: 14 },
    urbanization: { urban: 74, suburban: 11, rural: 15 },
  },
  UKR_SOU: {
    ethnicity: { ukrainian: 76, russian: 18, other: 6 },
    age: { young: 16, mid: 26, mature: 27, senior: 31 },
    education: { primary_or_below: 13, secondary: 34, vocational: 26, university: 27 },
    income: { low: 33, middle: 52, high: 15 },
    urbanization: { urban: 66, suburban: 12, rural: 22 },
  },
};

export default ukrRegionCensusData2027;
