import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { twRegionCensusData2027 } from "./data/twRegionCensusData2027";
import { twRegionCensusData1979 } from "./data/twRegionCensusData1979";

const TW_GROUP_IDS = [
  "hsinchu_taipei_tech",
  "southern_green_base",
  "urban_young_voters",
  "hakka_swing_towns",
  "middle_class_families",
  "senior_blue_voters",
  "small_business_owners",
  "eastern_indigenous_rural",
] as const;

type GroupId = (typeof TW_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const TW_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    hoklo: 72,
    hakka: 71,
    mainland_origin: 75,
    indigenous_other: 66,
  },
  age: { young: 64, mid: 70, mature: 75, senior: 76 },
  education: { primary_or_below: 69, secondary: 70, vocational: 71, university: 74 },
  income: { low: 67, middle: 72, high: 76 },
  urbanization: { urban: 74, suburban: 71, rural: 69 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  hsinchu_taipei_tech: {
    weights: [
      { dim: "education", key: "university", w: 0.45 },
      { dim: "income", key: "high", w: 0.3 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 1.0,
  },
  southern_green_base: {
    weights: [
      { dim: "ethnicity", key: "hoklo", w: 0.65 },
      { dim: "urbanization", key: "suburban", w: 0.2 },
      { dim: "income", key: "low", w: 0.15 },
    ],
    civicMultiplier: 1.05,
  },
  urban_young_voters: {
    weights: [
      { dim: "age", key: "young", w: 0.45 },
      { dim: "urbanization", key: "urban", w: 0.3 },
      { dim: "education", key: "university", w: 0.25 },
    ],
    civicMultiplier: 0.96,
  },
  hakka_swing_towns: {
    weights: [
      { dim: "ethnicity", key: "hakka", w: 0.7 },
      { dim: "urbanization", key: "suburban", w: 0.2 },
      { dim: "income", key: "middle", w: 0.1 },
    ],
    civicMultiplier: 1.02,
  },
  middle_class_families: {
    weights: [
      { dim: "income", key: "middle", w: 0.45 },
      { dim: "age", key: "mid", w: 0.3 },
      { dim: "education", key: "vocational", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  senior_blue_voters: {
    weights: [
      { dim: "age", key: "senior", w: 0.45 },
      { dim: "ethnicity", key: "mainland_origin", w: 0.35 },
      { dim: "education", key: "primary_or_below", w: 0.2 },
    ],
    civicMultiplier: 1.1,
  },
  small_business_owners: {
    weights: [
      { dim: "income", key: "high", w: 0.4 },
      { dim: "age", key: "mature", w: 0.35 },
      { dim: "education", key: "secondary", w: 0.25 },
    ],
    civicMultiplier: 1.04,
  },
  eastern_indigenous_rural: {
    weights: [
      { dim: "ethnicity", key: "indigenous_other", w: 0.55 },
      { dim: "urbanization", key: "rural", w: 0.35 },
      { dim: "income", key: "low", w: 0.1 },
    ],
    civicMultiplier: 0.98,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  hsinchu_taipei_tech: { economicLean: 1.4, socialLean: -1.4 },
  southern_green_base: { economicLean: -1.4, socialLean: -1.8 },
  urban_young_voters: { economicLean: -0.4, socialLean: -2.2 },
  hakka_swing_towns: { economicLean: 0.8, socialLean: 0.6 },
  middle_class_families: { economicLean: 0.2, socialLean: -0.2 },
  senior_blue_voters: { economicLean: 2.0, socialLean: 2.2 },
  small_business_owners: { economicLean: 1.8, socialLean: 0.8 },
  eastern_indigenous_rural: { economicLean: 0.4, socialLean: 1.0 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    hoklo: { economicLean: -0.6, socialLean: -1.0 },
    hakka: { economicLean: 0.8, socialLean: 0.6 },
    mainland_origin: { economicLean: 2.0, socialLean: 2.0 },
    indigenous_other: { economicLean: 0.4, socialLean: 1.0 },
  },
  age: {
    young: { economicLean: 0.0, socialLean: -2.0 },
    mid: { economicLean: -0.2, socialLean: -0.8 },
    mature: { economicLean: 0.8, socialLean: 0.6 },
    senior: { economicLean: 1.6, socialLean: 1.8 },
  },
  education: {
    primary_or_below: { economicLean: 0.2, socialLean: 1.4 },
    secondary: { economicLean: 0.4, socialLean: 0.6 },
    vocational: { economicLean: 0.2, socialLean: 0.2 },
    university: { economicLean: 0.6, socialLean: -1.4 },
  },
  income: {
    low: { economicLean: -1.4, socialLean: 0.0 },
    middle: { economicLean: 0.2, socialLean: -0.2 },
    high: { economicLean: 2.0, socialLean: 0.6 },
  },
  urbanization: {
    urban: { economicLean: 0.6, socialLean: -1.0 },
    suburban: { economicLean: -0.2, socialLean: -0.2 },
    rural: { economicLean: 0.6, socialLean: 1.2 },
  },
};

function twCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(twRegionCensusData2027).map(([regionId, census]) => [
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

/** Taiwan joins the full simulation in 2027. */
export function getTwModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "TW",
    categoryId: "tw_voterGroups",
    groupIds: [...TW_GROUP_IDS],
    dims: [...TW_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? twRegionCensusData1979 : twCensus(),
  };
}
