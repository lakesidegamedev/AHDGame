import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { krRegionCensusData2027 } from "./data/krRegionCensusData2027";
import { krRegionCensusData1979 } from "./data/krRegionCensusData1979";

const KR_GROUP_IDS = [
  "seoul_young_professionals",
  "chaebol_industrial_workers",
  "suburban_homeowners",
  "senior_conservatives",
  "honam_progressives",
  "yeongnam_traditionalists",
  "tech_startup_cohort",
  "provincial_small_business",
] as const;

type GroupId = (typeof KR_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const KR_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    capital_metro: 67,
    yeongnam: 68,
    honam: 70,
    chungcheong_other: 66,
  },
  age: { young: 58, mid: 65, mature: 73, senior: 77 },
  education: { primary_or_below: 68, secondary: 66, vocational: 65, university: 71 },
  income: { low: 63, middle: 69, high: 73 },
  urbanization: { urban: 69, suburban: 68, rural: 71 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  seoul_young_professionals: {
    weights: [
      { dim: "age", key: "young", w: 0.35 },
      { dim: "education", key: "university", w: 0.35 },
      { dim: "urbanization", key: "urban", w: 0.3 },
    ],
    civicMultiplier: 0.96,
  },
  chaebol_industrial_workers: {
    weights: [
      { dim: "education", key: "vocational", w: 0.4 },
      { dim: "income", key: "middle", w: 0.35 },
      { dim: "ethnicity", key: "yeongnam", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  suburban_homeowners: {
    weights: [
      { dim: "urbanization", key: "suburban", w: 0.45 },
      { dim: "income", key: "middle", w: 0.35 },
      { dim: "age", key: "mid", w: 0.2 },
    ],
    civicMultiplier: 1.04,
  },
  senior_conservatives: {
    weights: [
      { dim: "age", key: "senior", w: 0.6 },
      { dim: "age", key: "mature", w: 0.2 },
      { dim: "education", key: "primary_or_below", w: 0.2 },
    ],
    civicMultiplier: 1.12,
  },
  honam_progressives: {
    weights: [
      { dim: "ethnicity", key: "honam", w: 0.7 },
      { dim: "income", key: "low", w: 0.15 },
      { dim: "urbanization", key: "rural", w: 0.15 },
    ],
    civicMultiplier: 1.08,
  },
  yeongnam_traditionalists: {
    weights: [
      { dim: "ethnicity", key: "yeongnam", w: 0.65 },
      { dim: "age", key: "mature", w: 0.2 },
      { dim: "income", key: "high", w: 0.15 },
    ],
    civicMultiplier: 1.06,
  },
  tech_startup_cohort: {
    weights: [
      { dim: "education", key: "university", w: 0.4 },
      { dim: "income", key: "high", w: 0.3 },
      { dim: "ethnicity", key: "capital_metro", w: 0.3 },
    ],
    civicMultiplier: 0.94,
  },
  provincial_small_business: {
    weights: [
      { dim: "urbanization", key: "rural", w: 0.45 },
      { dim: "ethnicity", key: "chungcheong_other", w: 0.35 },
      { dim: "education", key: "secondary", w: 0.2 },
    ],
    civicMultiplier: 1.0,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  seoul_young_professionals: { economicLean: -0.6, socialLean: -1.8 },
  chaebol_industrial_workers: { economicLean: -1.2, socialLean: 0.4 },
  suburban_homeowners: { economicLean: 0.4, socialLean: 0.2 },
  senior_conservatives: { economicLean: 1.8, socialLean: 2.6 },
  honam_progressives: { economicLean: -2.4, socialLean: -1.2 },
  yeongnam_traditionalists: { economicLean: 2.2, socialLean: 2.0 },
  tech_startup_cohort: { economicLean: 1.6, socialLean: -1.6 },
  provincial_small_business: { economicLean: 0.8, socialLean: 0.8 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    capital_metro: { economicLean: -0.4, socialLean: -0.8 },
    yeongnam: { economicLean: 1.8, socialLean: 1.6 },
    honam: { economicLean: -2.2, socialLean: -1.4 },
    chungcheong_other: { economicLean: 0.2, socialLean: 0.4 },
  },
  age: {
    young: { economicLean: 0.2, socialLean: -1.6 },
    mid: { economicLean: -0.6, socialLean: -0.8 },
    mature: { economicLean: 0.8, socialLean: 1.0 },
    senior: { economicLean: 1.8, socialLean: 2.4 },
  },
  education: {
    primary_or_below: { economicLean: 0.6, socialLean: 2.0 },
    secondary: { economicLean: 0.2, socialLean: 0.8 },
    vocational: { economicLean: -0.6, socialLean: 0.2 },
    university: { economicLean: -0.2, socialLean: -1.2 },
  },
  income: {
    low: { economicLean: -1.8, socialLean: 0.4 },
    middle: { economicLean: -0.2, socialLean: 0.0 },
    high: { economicLean: 2.2, socialLean: 0.8 },
  },
  urbanization: {
    urban: { economicLean: -0.2, socialLean: -1.0 },
    suburban: { economicLean: -0.4, socialLean: -0.2 },
    rural: { economicLean: 1.0, socialLean: 1.6 },
  },
};

function krCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(krRegionCensusData2027).map(([regionId, census]) => [
      regionId,
      {
        ethnicity: census.ethnicity,
        age: census.age,
        education: census.education,
        income: census.income,
        urbanization: census.urbanization,
      },
    ])
  );
}

/** South Korea joins the full simulation in 2027. */
export function getKrModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "KR",
    categoryId: "kr_voterGroups",
    groupIds: [...KR_GROUP_IDS],
    dims: [...KR_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? krRegionCensusData1979 : krCensus(),
  };
}
