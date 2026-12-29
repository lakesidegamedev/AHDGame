import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { mxRegionCensusData2027 } from "./data/mxRegionCensusData2027";
import { mxRegionCensusData1979 } from "./data/mxRegionCensusData1979";

const MX_GROUP_IDS = [
  "cdmx_progressives",
  "northern_industrial_workers",
  "bajio_catholic_conservatives",
  "southern_welfare_voters",
  "border_business_owners",
  "urban_middle_class",
  "gulf_energy_workforce",
  "young_metropolitan_voters",
] as const;

type GroupId = (typeof MX_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const MX_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    central_mestizo: 64,
    northern_border: 58,
    bajio_western: 62,
    indigenous_southern: 60,
  },
  age: { young: 52, mid: 60, mature: 68, senior: 70 },
  education: { primary_or_below: 56, secondary: 58, vocational: 62, university: 68 },
  income: { low: 58, middle: 62, high: 68 },
  urbanization: { urban: 64, suburban: 60, rural: 58 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  cdmx_progressives: {
    weights: [
      { dim: "ethnicity", key: "central_mestizo", w: 0.4 },
      { dim: "education", key: "university", w: 0.35 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 1.04,
  },
  northern_industrial_workers: {
    weights: [
      { dim: "ethnicity", key: "northern_border", w: 0.45 },
      { dim: "education", key: "vocational", w: 0.3 },
      { dim: "income", key: "middle", w: 0.25 },
    ],
    civicMultiplier: 0.96,
  },
  bajio_catholic_conservatives: {
    weights: [
      { dim: "ethnicity", key: "bajio_western", w: 0.55 },
      { dim: "age", key: "mature", w: 0.25 },
      { dim: "urbanization", key: "suburban", w: 0.2 },
    ],
    civicMultiplier: 1.06,
  },
  southern_welfare_voters: {
    weights: [
      { dim: "ethnicity", key: "indigenous_southern", w: 0.45 },
      { dim: "income", key: "low", w: 0.35 },
      { dim: "urbanization", key: "rural", w: 0.2 },
    ],
    civicMultiplier: 1.0,
  },
  border_business_owners: {
    weights: [
      { dim: "ethnicity", key: "northern_border", w: 0.4 },
      { dim: "income", key: "high", w: 0.4 },
      { dim: "education", key: "university", w: 0.2 },
    ],
    civicMultiplier: 1.08,
  },
  urban_middle_class: {
    weights: [
      { dim: "income", key: "middle", w: 0.45 },
      { dim: "urbanization", key: "urban", w: 0.3 },
      { dim: "age", key: "mid", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  gulf_energy_workforce: {
    weights: [
      { dim: "education", key: "secondary", w: 0.4 },
      { dim: "income", key: "middle", w: 0.35 },
      { dim: "age", key: "mid", w: 0.25 },
    ],
    civicMultiplier: 0.98,
  },
  young_metropolitan_voters: {
    weights: [
      { dim: "age", key: "young", w: 0.5 },
      { dim: "urbanization", key: "urban", w: 0.3 },
      { dim: "education", key: "university", w: 0.2 },
    ],
    civicMultiplier: 0.92,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  cdmx_progressives: { economicLean: -2.0, socialLean: -2.2 },
  northern_industrial_workers: { economicLean: 0.8, socialLean: 0.2 },
  bajio_catholic_conservatives: { economicLean: 1.8, socialLean: 2.6 },
  southern_welfare_voters: { economicLean: -2.8, socialLean: 0.4 },
  border_business_owners: { economicLean: 2.8, socialLean: 0.8 },
  urban_middle_class: { economicLean: 0.4, socialLean: -0.6 },
  gulf_energy_workforce: { economicLean: -1.4, socialLean: 0.6 },
  young_metropolitan_voters: { economicLean: -0.8, socialLean: -2.0 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    central_mestizo: { economicLean: -1.2, socialLean: -1.0 },
    northern_border: { economicLean: 1.4, socialLean: 0.4 },
    bajio_western: { economicLean: 1.2, socialLean: 1.8 },
    indigenous_southern: { economicLean: -2.4, socialLean: 0.4 },
  },
  age: {
    young: { economicLean: -0.8, socialLean: -1.8 },
    mid: { economicLean: -0.2, socialLean: -0.2 },
    mature: { economicLean: 0.4, socialLean: 1.0 },
    senior: { economicLean: -0.4, socialLean: 1.6 },
  },
  education: {
    primary_or_below: { economicLean: -2.2, socialLean: 1.0 },
    secondary: { economicLean: -0.8, socialLean: 0.4 },
    vocational: { economicLean: 0.4, socialLean: 0.2 },
    university: { economicLean: 1.0, socialLean: -1.4 },
  },
  income: {
    low: { economicLean: -2.4, socialLean: 0.6 },
    middle: { economicLean: 0.2, socialLean: 0.0 },
    high: { economicLean: 2.6, socialLean: 0.6 },
  },
  urbanization: {
    urban: { economicLean: -0.4, socialLean: -1.2 },
    suburban: { economicLean: 0.6, socialLean: 0.6 },
    rural: { economicLean: -1.8, socialLean: 1.4 },
  },
};

function mxCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(mxRegionCensusData2027).map(([regionId, census]) => [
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

/** Mexico joins the full simulation in 2027. */
export function getMxModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "MX",
    categoryId: "mx_voterGroups",
    groupIds: [...MX_GROUP_IDS],
    dims: [...MX_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? mxRegionCensusData1979 : mxCensus(),
  };
}
