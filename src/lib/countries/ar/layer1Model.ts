import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { arRegionCensusData2027 } from "./data/arRegionCensusData2027";

const AR_GROUP_IDS = [
  "porteno_professionals",
  "conurbano_working_class",
  "pampa_agribusiness",
  "cordoba_moderates",
  "interior_peronists",
  "patagonian_energy_workers",
  "libertarian_youth",
  "university_progressives",
] as const;

type GroupId = (typeof AR_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const AR_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    pampa_rioplatense: 76,
    interior_criollo: 74,
    andean_northwest: 72,
    guarani_northeast: 70,
    patagonian_southern: 73,
  },
  age: { young: 62, mid: 72, mature: 78, senior: 76 },
  education: { primary_or_below: 66, secondary: 72, vocational: 75, university: 80 },
  income: { low: 68, middle: 75, high: 80 },
  urbanization: { urban: 74, suburban: 72, rural: 70 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  porteno_professionals: {
    weights: [
      { dim: "ethnicity", key: "pampa_rioplatense", w: 0.4 },
      { dim: "education", key: "university", w: 0.35 },
      { dim: "income", key: "high", w: 0.25 },
    ],
    civicMultiplier: 1.08,
  },
  conurbano_working_class: {
    weights: [
      { dim: "ethnicity", key: "pampa_rioplatense", w: 0.35 },
      { dim: "income", key: "low", w: 0.4 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  pampa_agribusiness: {
    weights: [
      { dim: "ethnicity", key: "pampa_rioplatense", w: 0.35 },
      { dim: "urbanization", key: "rural", w: 0.4 },
      { dim: "income", key: "middle", w: 0.25 },
    ],
    civicMultiplier: 1.06,
  },
  cordoba_moderates: {
    weights: [
      { dim: "ethnicity", key: "interior_criollo", w: 0.45 },
      { dim: "income", key: "middle", w: 0.3 },
      { dim: "urbanization", key: "suburban", w: 0.25 },
    ],
    civicMultiplier: 1.04,
  },
  interior_peronists: {
    weights: [
      { dim: "ethnicity", key: "andean_northwest", w: 0.4 },
      { dim: "ethnicity", key: "guarani_northeast", w: 0.35 },
      { dim: "income", key: "low", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  patagonian_energy_workers: {
    weights: [
      { dim: "ethnicity", key: "patagonian_southern", w: 0.5 },
      { dim: "education", key: "vocational", w: 0.3 },
      { dim: "income", key: "middle", w: 0.2 },
    ],
    civicMultiplier: 1.04,
  },
  libertarian_youth: {
    weights: [
      { dim: "age", key: "young", w: 0.5 },
      { dim: "education", key: "secondary", w: 0.25 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 0.96,
  },
  university_progressives: {
    weights: [
      { dim: "education", key: "university", w: 0.45 },
      { dim: "age", key: "mid", w: 0.3 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 1.08,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  porteno_professionals: { economicLean: 2.2, socialLean: -0.8 },
  conurbano_working_class: { economicLean: -2.6, socialLean: 0.2 },
  pampa_agribusiness: { economicLean: 3.0, socialLean: 1.4 },
  cordoba_moderates: { economicLean: 1.8, socialLean: 0.6 },
  interior_peronists: { economicLean: -2.4, socialLean: 1.2 },
  patagonian_energy_workers: { economicLean: 0.8, socialLean: -0.4 },
  libertarian_youth: { economicLean: 3.2, socialLean: 0.8 },
  university_progressives: { economicLean: -1.8, socialLean: -2.0 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    pampa_rioplatense: { economicLean: 0.4, socialLean: -0.4 },
    interior_criollo: { economicLean: 1.2, socialLean: 0.8 },
    andean_northwest: { economicLean: -1.8, socialLean: 1.4 },
    guarani_northeast: { economicLean: -2.0, socialLean: 1.0 },
    patagonian_southern: { economicLean: 0.6, socialLean: -0.6 },
  },
  age: {
    young: { economicLean: 1.8, socialLean: -0.6 },
    mid: { economicLean: 0.2, socialLean: -0.2 },
    mature: { economicLean: -0.6, socialLean: 0.6 },
    senior: { economicLean: -0.4, socialLean: 1.4 },
  },
  education: {
    primary_or_below: { economicLean: -2.2, socialLean: 1.2 },
    secondary: { economicLean: 0.2, socialLean: 0.4 },
    vocational: { economicLean: 0.8, socialLean: 0.2 },
    university: { economicLean: 0.4, socialLean: -1.4 },
  },
  income: {
    low: { economicLean: -2.4, socialLean: 0.8 },
    middle: { economicLean: 0.8, socialLean: 0.0 },
    high: { economicLean: 2.8, socialLean: -0.4 },
  },
  urbanization: {
    urban: { economicLean: -0.2, socialLean: -0.8 },
    suburban: { economicLean: 0.6, socialLean: 0.4 },
    rural: { economicLean: 1.8, socialLean: 1.4 },
  },
};

function arCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(arRegionCensusData2027).map(([regionId, census]) => [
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

/** Argentina joins the full simulation in 2027. */
export function getArModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027") return null;
  return {
    countryId: "AR",
    categoryId: "ar_voterGroups",
    groupIds: [...AR_GROUP_IDS],
    dims: [...AR_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: arCensus(),
  };
}
