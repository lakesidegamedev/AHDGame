import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { zaRegionCensusData2027 } from "./data/zaRegionCensusData2027";
import { zaRegionCensusData1979 } from "./data/zaRegionCensusData1979";

const ZA_GROUP_IDS = [
  "gauteng_middle_class",
  "anc_heartland_voters",
  "western_cape_liberals",
  "kzn_populists",
  "zulu_traditionalists",
  "radical_urban_youth",
  "mining_industrial_labor",
  "cape_working_communities",
] as const;

type GroupId = (typeof ZA_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const ZA_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    gauteng_metro: 62,
    zulu_kzn: 60,
    cape_diverse: 66,
    xhosa_eastern: 58,
    northern_interior: 56,
  },
  age: { young: 48, mid: 58, mature: 68, senior: 72 },
  education: { primary_or_below: 54, secondary: 58, vocational: 62, university: 70 },
  income: { low: 54, middle: 62, high: 70 },
  urbanization: { urban: 64, suburban: 60, rural: 56 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  gauteng_middle_class: {
    weights: [
      { dim: "ethnicity", key: "gauteng_metro", w: 0.4 },
      { dim: "income", key: "middle", w: 0.35 },
      { dim: "urbanization", key: "urban", w: 0.25 },
    ],
    civicMultiplier: 1.06,
  },
  anc_heartland_voters: {
    weights: [
      { dim: "ethnicity", key: "northern_interior", w: 0.45 },
      { dim: "ethnicity", key: "xhosa_eastern", w: 0.3 },
      { dim: "age", key: "mature", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  western_cape_liberals: {
    weights: [
      { dim: "ethnicity", key: "cape_diverse", w: 0.5 },
      { dim: "income", key: "high", w: 0.3 },
      { dim: "education", key: "university", w: 0.2 },
    ],
    civicMultiplier: 1.1,
  },
  kzn_populists: {
    weights: [
      { dim: "ethnicity", key: "zulu_kzn", w: 0.55 },
      { dim: "income", key: "low", w: 0.25 },
      { dim: "age", key: "mid", w: 0.2 },
    ],
    civicMultiplier: 1.04,
  },
  zulu_traditionalists: {
    weights: [
      { dim: "ethnicity", key: "zulu_kzn", w: 0.45 },
      { dim: "urbanization", key: "rural", w: 0.35 },
      { dim: "age", key: "senior", w: 0.2 },
    ],
    civicMultiplier: 1.0,
  },
  radical_urban_youth: {
    weights: [
      { dim: "age", key: "young", w: 0.5 },
      { dim: "income", key: "low", w: 0.3 },
      { dim: "urbanization", key: "urban", w: 0.2 },
    ],
    civicMultiplier: 0.9,
  },
  mining_industrial_labor: {
    weights: [
      { dim: "education", key: "vocational", w: 0.4 },
      { dim: "ethnicity", key: "northern_interior", w: 0.35 },
      { dim: "income", key: "middle", w: 0.25 },
    ],
    civicMultiplier: 1.02,
  },
  cape_working_communities: {
    weights: [
      { dim: "ethnicity", key: "cape_diverse", w: 0.45 },
      { dim: "education", key: "secondary", w: 0.3 },
      { dim: "urbanization", key: "suburban", w: 0.25 },
    ],
    civicMultiplier: 0.98,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  gauteng_middle_class: { economicLean: 1.0, socialLean: -0.8 },
  anc_heartland_voters: { economicLean: -1.6, socialLean: 0.4 },
  western_cape_liberals: { economicLean: 2.6, socialLean: -1.4 },
  kzn_populists: { economicLean: -2.8, socialLean: 2.2 },
  zulu_traditionalists: { economicLean: 0.2, socialLean: 3.0 },
  radical_urban_youth: { economicLean: -3.4, socialLean: -0.4 },
  mining_industrial_labor: { economicLean: -2.0, socialLean: 0.8 },
  cape_working_communities: { economicLean: 0.8, socialLean: 1.8 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    gauteng_metro: { economicLean: 0.2, socialLean: -0.4 },
    zulu_kzn: { economicLean: -1.4, socialLean: 2.2 },
    cape_diverse: { economicLean: 1.8, socialLean: 0.0 },
    xhosa_eastern: { economicLean: -1.8, socialLean: 0.4 },
    northern_interior: { economicLean: -1.6, socialLean: 0.8 },
  },
  age: {
    young: { economicLean: -2.0, socialLean: -1.0 },
    mid: { economicLean: -0.4, socialLean: 0.2 },
    mature: { economicLean: 0.0, socialLean: 1.2 },
    senior: { economicLean: -0.2, socialLean: 1.8 },
  },
  education: {
    primary_or_below: { economicLean: -2.0, socialLean: 1.4 },
    secondary: { economicLean: -1.0, socialLean: 0.6 },
    vocational: { economicLean: -0.2, socialLean: 0.6 },
    university: { economicLean: 1.6, socialLean: -1.2 },
  },
  income: {
    low: { economicLean: -2.6, socialLean: 1.0 },
    middle: { economicLean: 0.2, socialLean: 0.2 },
    high: { economicLean: 2.8, socialLean: -0.4 },
  },
  urbanization: {
    urban: { economicLean: 0.0, socialLean: -0.8 },
    suburban: { economicLean: 0.8, socialLean: 0.4 },
    rural: { economicLean: -1.4, socialLean: 2.2 },
  },
};

function zaCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(zaRegionCensusData2027).map(([regionId, census]) => [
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

/** South Africa joins the full simulation in 2027. */
export function getZaModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "ZA",
    categoryId: "za_voterGroups",
    groupIds: [...ZA_GROUP_IDS],
    dims: [...ZA_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? zaRegionCensusData1979 : zaCensus(),
  };
}
