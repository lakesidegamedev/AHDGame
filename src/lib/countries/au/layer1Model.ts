import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { auRegionCensusData2027 } from "./data/auRegionCensusData2027";
import { auRegionCensusData1979 } from "./data/auRegionCensusData1979";

const AU_GROUP_IDS = [
  "suburban_families",
  "inner_city_progressives",
  "regional_resource_voters",
  "multicultural_metro",
  "working_class_trades",
  "retirees",
  "business_professionals",
  "first_nations",
] as const;

type GroupId = (typeof AU_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const AU_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    anglo_celtic: 92,
    asian_australian: 89,
    indigenous: 74,
    other_background: 88,
  },
  age: { young: 85, mid: 89, mature: 93, senior: 94 },
  education: { no_certificate: 84, high_school: 88, vocational: 91, university: 93 },
  income: { low: 86, middle: 90, high: 93 },
  urbanization: { urban: 90, suburban: 91, rural: 89 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  suburban_families: {
    weights: [
      { dim: "urbanization", key: "suburban", w: 0.4 },
      { dim: "age", key: "mid", w: 0.3 },
      { dim: "income", key: "middle", w: 0.3 },
    ],
    civicMultiplier: 1.0,
  },
  inner_city_progressives: {
    weights: [
      { dim: "urbanization", key: "urban", w: 0.4 },
      { dim: "education", key: "university", w: 0.35 },
      { dim: "age", key: "young", w: 0.25 },
    ],
    civicMultiplier: 1.05,
  },
  regional_resource_voters: {
    weights: [
      { dim: "urbanization", key: "rural", w: 0.45 },
      { dim: "education", key: "vocational", w: 0.3 },
      { dim: "ethnicity", key: "anglo_celtic", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  multicultural_metro: {
    weights: [
      { dim: "ethnicity", key: "asian_australian", w: 0.5 },
      { dim: "ethnicity", key: "other_background", w: 0.25 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 0.98,
  },
  working_class_trades: {
    weights: [
      { dim: "education", key: "vocational", w: 0.4 },
      { dim: "income", key: "low", w: 0.35 },
      { dim: "education", key: "high_school", w: 0.25 },
    ],
    civicMultiplier: 0.97,
  },
  retirees: {
    weights: [
      { dim: "age", key: "senior", w: 0.65 },
      { dim: "income", key: "middle", w: 0.2 },
      { dim: "urbanization", key: "suburban", w: 0.15 },
    ],
    civicMultiplier: 1.08,
  },
  business_professionals: {
    weights: [
      { dim: "income", key: "high", w: 0.5 },
      { dim: "education", key: "university", w: 0.3 },
      { dim: "urbanization", key: "urban", w: 0.2 },
    ],
    civicMultiplier: 1.05,
  },
  first_nations: {
    weights: [
      { dim: "ethnicity", key: "indigenous", w: 0.75 },
      { dim: "urbanization", key: "rural", w: 0.25 },
    ],
    civicMultiplier: 0.9,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  suburban_families: { economicLean: 0.2, socialLean: 0.1 },
  inner_city_progressives: { economicLean: -2.2, socialLean: -3.0 },
  regional_resource_voters: { economicLean: 2.2, socialLean: 2.0 },
  multicultural_metro: { economicLean: -0.4, socialLean: -0.4 },
  working_class_trades: { economicLean: -1.4, socialLean: 0.8 },
  retirees: { economicLean: 1.2, socialLean: 1.6 },
  business_professionals: { economicLean: 2.4, socialLean: -0.8 },
  first_nations: { economicLean: -2.2, socialLean: -1.2 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    anglo_celtic: { economicLean: 0.6, socialLean: 0.4 },
    asian_australian: { economicLean: 0.4, socialLean: -0.2 },
    indigenous: { economicLean: -2.0, socialLean: -1.2 },
    other_background: { economicLean: -0.5, socialLean: -0.6 },
  },
  age: {
    young: { economicLean: -1.6, socialLean: -2.4 },
    mid: { economicLean: -0.2, socialLean: -0.6 },
    mature: { economicLean: 0.8, socialLean: 0.6 },
    senior: { economicLean: 1.4, socialLean: 1.6 },
  },
  education: {
    no_certificate: { economicLean: 0.2, socialLean: 1.4 },
    high_school: { economicLean: 0.6, socialLean: 0.8 },
    vocational: { economicLean: 0.5, socialLean: 0.6 },
    university: { economicLean: -1.2, socialLean: -1.8 },
  },
  income: {
    low: { economicLean: -1.6, socialLean: 0.2 },
    middle: { economicLean: 0.1, socialLean: 0.1 },
    high: { economicLean: 2.0, socialLean: -0.6 },
  },
  urbanization: {
    urban: { economicLean: -1.2, socialLean: -1.6 },
    suburban: { economicLean: 0.3, socialLean: 0.2 },
    rural: { economicLean: 2.0, socialLean: 1.8 },
  },
};

function auCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(auRegionCensusData2027).map(([regionId, census]) => [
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

/** Australia joins the full simulation in 2027. */
export function getAuModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "AU",
    categoryId: "au_voterGroups",
    groupIds: [...AU_GROUP_IDS],
    dims: [...AU_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? auRegionCensusData1979 : auCensus(),
  };
}
