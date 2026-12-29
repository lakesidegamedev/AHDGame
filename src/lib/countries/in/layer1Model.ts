import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { inRegionCensusData2027 } from "./data/inRegionCensusData2027";
import { inRegionCensusData1979 } from "./data/inRegionCensusData1979";

const IN_GROUP_IDS = [
  "rural_farming_families",
  "urban_middle_class",
  "tech_professionals",
  "working_class_labour",
  "senior_households",
  "business_traders",
  "southern_regionalists",
  "northeast_communities",
] as const;

type GroupId = (typeof IN_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const IN_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    indo_aryan: 66,
    dravidian: 71,
    tibeto_burman: 68,
    austroasiatic_other: 63,
  },
  age: { young: 58, mid: 67, mature: 72, senior: 69 },
  education: { primary_or_below: 64, secondary: 66, vocational: 68, university: 65 },
  income: { low: 67, middle: 66, high: 62 },
  urbanization: { urban: 60, suburban: 66, rural: 70 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  rural_farming_families: {
    weights: [
      { dim: "urbanization", key: "rural", w: 0.45 },
      { dim: "income", key: "low", w: 0.3 },
      { dim: "education", key: "primary_or_below", w: 0.25 },
    ],
    civicMultiplier: 1.05,
  },
  urban_middle_class: {
    weights: [
      { dim: "urbanization", key: "urban", w: 0.35 },
      { dim: "income", key: "middle", w: 0.4 },
      { dim: "education", key: "secondary", w: 0.25 },
    ],
    civicMultiplier: 0.95,
  },
  tech_professionals: {
    weights: [
      { dim: "education", key: "university", w: 0.45 },
      { dim: "urbanization", key: "urban", w: 0.3 },
      { dim: "age", key: "young", w: 0.25 },
    ],
    civicMultiplier: 0.9,
  },
  working_class_labour: {
    weights: [
      { dim: "income", key: "low", w: 0.4 },
      { dim: "education", key: "secondary", w: 0.3 },
      { dim: "urbanization", key: "suburban", w: 0.3 },
    ],
    civicMultiplier: 1.0,
  },
  senior_households: {
    weights: [
      { dim: "age", key: "senior", w: 0.6 },
      { dim: "age", key: "mature", w: 0.2 },
      { dim: "income", key: "middle", w: 0.2 },
    ],
    civicMultiplier: 1.05,
  },
  business_traders: {
    weights: [
      { dim: "income", key: "high", w: 0.5 },
      { dim: "education", key: "vocational", w: 0.25 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 1.0,
  },
  southern_regionalists: {
    weights: [
      { dim: "ethnicity", key: "dravidian", w: 0.7 },
      { dim: "education", key: "university", w: 0.15 },
      { dim: "urbanization", key: "suburban", w: 0.15 },
    ],
    civicMultiplier: 1.08,
  },
  northeast_communities: {
    weights: [
      { dim: "ethnicity", key: "tibeto_burman", w: 0.65 },
      { dim: "ethnicity", key: "austroasiatic_other", w: 0.2 },
      { dim: "urbanization", key: "rural", w: 0.15 },
    ],
    civicMultiplier: 1.0,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  rural_farming_families: { economicLean: -1.5, socialLean: 1.5 },
  urban_middle_class: { economicLean: 1.2, socialLean: 0.8 },
  tech_professionals: { economicLean: 1.8, socialLean: -1.2 },
  working_class_labour: { economicLean: -2.0, socialLean: 0.5 },
  senior_households: { economicLean: 0.4, socialLean: 2.0 },
  business_traders: { economicLean: 2.8, socialLean: 1.8 },
  southern_regionalists: { economicLean: -1.5, socialLean: -0.8 },
  northeast_communities: { economicLean: -0.8, socialLean: 0.2 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    indo_aryan: { economicLean: 0.6, socialLean: 1.2 },
    dravidian: { economicLean: -1.4, socialLean: -0.9 },
    tibeto_burman: { economicLean: -0.6, socialLean: 0.2 },
    austroasiatic_other: { economicLean: -1.6, socialLean: 0.3 },
  },
  age: {
    young: { economicLean: 0.2, socialLean: -0.8 },
    mid: { economicLean: 0.4, socialLean: 0.4 },
    mature: { economicLean: 0.6, socialLean: 1.2 },
    senior: { economicLean: 0.2, socialLean: 1.8 },
  },
  education: {
    primary_or_below: { economicLean: -1.4, socialLean: 1.2 },
    secondary: { economicLean: -0.2, socialLean: 0.8 },
    vocational: { economicLean: 0.8, socialLean: 0.4 },
    university: { economicLean: 1.0, socialLean: -0.8 },
  },
  income: {
    low: { economicLean: -1.8, socialLean: 0.6 },
    middle: { economicLean: 0.6, socialLean: 0.8 },
    high: { economicLean: 2.4, socialLean: 0.6 },
  },
  urbanization: {
    urban: { economicLean: 1.2, socialLean: -0.6 },
    suburban: { economicLean: 0.2, socialLean: 0.4 },
    rural: { economicLean: -1.2, socialLean: 1.4 },
  },
};

function inCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(inRegionCensusData2027).map(([regionId, census]) => [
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

/** India joins the full simulation in 2027. */
export function getInModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "IN",
    categoryId: "in_voterGroups",
    groupIds: [...IN_GROUP_IDS],
    dims: [...IN_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? inRegionCensusData1979 : inCensus(),
  };
}
