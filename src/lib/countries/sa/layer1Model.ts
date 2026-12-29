import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { saRegionCensusData2027 } from "./data/saRegionCensusData2027";
import { saRegionCensusData1979 } from "./data/saRegionCensusData1979";

const SA_GROUP_IDS = [
  "riyadh_urban_youth",
  "energy_sector_workforce",
  "vision_technocrats",
  "hejazi_merchants",
  "najdi_traditionalists",
  "eastern_professionals",
  "provincial_tribal_elders",
  "public_sector_families",
] as const;

type GroupId = (typeof SA_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const SA_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    najdi_central: 64,
    hejazi_west: 58,
    eastern_gulf: 60,
    southern_northern: 56,
  },
  age: { young: 52, mid: 60, mature: 68, senior: 70 },
  education: { primary_or_below: 54, secondary: 58, vocational: 62, university: 66 },
  income: { low: 52, middle: 62, high: 70 },
  urbanization: { urban: 62, suburban: 60, rural: 58 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  riyadh_urban_youth: {
    weights: [
      { dim: "age", key: "young", w: 0.45 },
      { dim: "urbanization", key: "urban", w: 0.35 },
      { dim: "education", key: "university", w: 0.2 },
    ],
    civicMultiplier: 0.94,
  },
  energy_sector_workforce: {
    weights: [
      { dim: "ethnicity", key: "eastern_gulf", w: 0.45 },
      { dim: "education", key: "vocational", w: 0.3 },
      { dim: "income", key: "high", w: 0.25 },
    ],
    civicMultiplier: 1.04,
  },
  vision_technocrats: {
    weights: [
      { dim: "education", key: "university", w: 0.45 },
      { dim: "income", key: "high", w: 0.35 },
      { dim: "urbanization", key: "urban", w: 0.2 },
    ],
    civicMultiplier: 1.08,
  },
  hejazi_merchants: {
    weights: [
      { dim: "ethnicity", key: "hejazi_west", w: 0.6 },
      { dim: "income", key: "middle", w: 0.25 },
      { dim: "urbanization", key: "suburban", w: 0.15 },
    ],
    civicMultiplier: 1.0,
  },
  najdi_traditionalists: {
    weights: [
      { dim: "ethnicity", key: "najdi_central", w: 0.55 },
      { dim: "age", key: "mature", w: 0.25 },
      { dim: "age", key: "senior", w: 0.2 },
    ],
    civicMultiplier: 1.1,
  },
  eastern_professionals: {
    weights: [
      { dim: "ethnicity", key: "eastern_gulf", w: 0.5 },
      { dim: "education", key: "university", w: 0.3 },
      { dim: "age", key: "mid", w: 0.2 },
    ],
    civicMultiplier: 0.98,
  },
  provincial_tribal_elders: {
    weights: [
      { dim: "ethnicity", key: "southern_northern", w: 0.5 },
      { dim: "urbanization", key: "rural", w: 0.35 },
      { dim: "education", key: "primary_or_below", w: 0.15 },
    ],
    civicMultiplier: 1.02,
  },
  public_sector_families: {
    weights: [
      { dim: "income", key: "middle", w: 0.45 },
      { dim: "education", key: "secondary", w: 0.3 },
      { dim: "age", key: "mid", w: 0.25 },
    ],
    civicMultiplier: 1.0,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  riyadh_urban_youth: { economicLean: 1.2, socialLean: 0.4 },
  energy_sector_workforce: { economicLean: 1.6, socialLean: 2.0 },
  vision_technocrats: { economicLean: 2.4, socialLean: 0.8 },
  hejazi_merchants: { economicLean: 1.8, socialLean: 1.6 },
  najdi_traditionalists: { economicLean: 0.4, socialLean: 3.8 },
  eastern_professionals: { economicLean: 0.8, socialLean: 1.2 },
  provincial_tribal_elders: { economicLean: -0.4, socialLean: 3.6 },
  public_sector_families: { economicLean: 0.2, socialLean: 2.6 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    najdi_central: { economicLean: 1.0, socialLean: 3.2 },
    hejazi_west: { economicLean: 1.6, socialLean: 1.8 },
    eastern_gulf: { economicLean: 1.2, socialLean: 1.4 },
    southern_northern: { economicLean: -0.2, socialLean: 3.4 },
  },
  age: {
    young: { economicLean: 1.2, socialLean: 0.8 },
    mid: { economicLean: 1.0, socialLean: 2.0 },
    mature: { economicLean: 0.6, socialLean: 3.0 },
    senior: { economicLean: 0.2, socialLean: 3.8 },
  },
  education: {
    primary_or_below: { economicLean: -0.4, socialLean: 3.6 },
    secondary: { economicLean: 0.4, socialLean: 2.8 },
    vocational: { economicLean: 1.0, socialLean: 2.2 },
    university: { economicLean: 1.8, socialLean: 1.0 },
  },
  income: {
    low: { economicLean: -0.8, socialLean: 2.8 },
    middle: { economicLean: 0.8, socialLean: 2.4 },
    high: { economicLean: 2.2, socialLean: 1.6 },
  },
  urbanization: {
    urban: { economicLean: 1.4, socialLean: 1.6 },
    suburban: { economicLean: 0.8, socialLean: 2.4 },
    rural: { economicLean: -0.2, socialLean: 3.6 },
  },
};

function saCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(saRegionCensusData2027).map(([regionId, census]) => [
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

/** Saudi Arabia joins the full simulation in 2027. */
export function getSaModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "SA",
    categoryId: "sa_voterGroups",
    groupIds: [...SA_GROUP_IDS],
    dims: [...SA_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? saRegionCensusData1979 : saCensus(),
  };
}
