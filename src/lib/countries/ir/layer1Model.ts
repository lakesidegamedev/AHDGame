import type { CountryLayer1Model, DemographicPosition } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import { irRegionCensusData2027 } from "./data/irRegionCensusData2027";
import { irRegionCensusData1979 } from "./data/irRegionCensusData1979";

const IR_GROUP_IDS = [
  "tehran_urban_reformists",
  "bazaar_merchants",
  "industrial_energy_workers",
  "conservative_clerical_base",
  "azeri_commercial_voters",
  "khorasan_traditionalists",
  "university_youth_cohort",
  "rural_agrarian_households",
] as const;

type GroupId = (typeof IR_GROUP_IDS)[number];
type Composition = CountryLayer1Model["composition"][string];

export const IR_LAYER1_DIMS = ["ethnicity", "age", "education", "income", "urbanization"];

const TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: {
    persian_central: 52,
    azeri_northwestern: 54,
    khuzestani_gulf: 50,
    khorasan_eastern: 56,
  },
  age: { young: 38, mid: 48, mature: 58, senior: 64 },
  education: { primary_or_below: 58, secondary: 52, vocational: 50, university: 46 },
  income: { low: 54, middle: 50, high: 48 },
  urbanization: { urban: 46, suburban: 52, rural: 62 },
};

const COMPOSITION: Record<GroupId, Composition> = {
  tehran_urban_reformists: {
    weights: [
      { dim: "ethnicity", key: "persian_central", w: 0.35 },
      { dim: "urbanization", key: "urban", w: 0.35 },
      { dim: "education", key: "university", w: 0.3 },
    ],
    civicMultiplier: 0.94,
  },
  bazaar_merchants: {
    weights: [
      { dim: "income", key: "high", w: 0.4 },
      { dim: "urbanization", key: "suburban", w: 0.35 },
      { dim: "age", key: "mature", w: 0.25 },
    ],
    civicMultiplier: 1.06,
  },
  industrial_energy_workers: {
    weights: [
      { dim: "ethnicity", key: "khuzestani_gulf", w: 0.45 },
      { dim: "education", key: "vocational", w: 0.35 },
      { dim: "income", key: "middle", w: 0.2 },
    ],
    civicMultiplier: 1.0,
  },
  conservative_clerical_base: {
    weights: [
      { dim: "age", key: "senior", w: 0.45 },
      { dim: "education", key: "primary_or_below", w: 0.3 },
      { dim: "age", key: "mature", w: 0.25 },
    ],
    civicMultiplier: 1.18,
  },
  azeri_commercial_voters: {
    weights: [
      { dim: "ethnicity", key: "azeri_northwestern", w: 0.6 },
      { dim: "income", key: "middle", w: 0.25 },
      { dim: "education", key: "secondary", w: 0.15 },
    ],
    civicMultiplier: 1.04,
  },
  khorasan_traditionalists: {
    weights: [
      { dim: "ethnicity", key: "khorasan_eastern", w: 0.6 },
      { dim: "urbanization", key: "rural", w: 0.25 },
      { dim: "age", key: "mature", w: 0.15 },
    ],
    civicMultiplier: 1.1,
  },
  university_youth_cohort: {
    weights: [
      { dim: "age", key: "young", w: 0.5 },
      { dim: "education", key: "university", w: 0.3 },
      { dim: "urbanization", key: "urban", w: 0.2 },
    ],
    civicMultiplier: 0.86,
  },
  rural_agrarian_households: {
    weights: [
      { dim: "urbanization", key: "rural", w: 0.55 },
      { dim: "income", key: "low", w: 0.3 },
      { dim: "education", key: "primary_or_below", w: 0.15 },
    ],
    civicMultiplier: 1.08,
  },
};

const DEFAULT_LEANS: Record<GroupId, DemographicPosition> = {
  tehran_urban_reformists: { economicLean: -0.6, socialLean: -1.6 },
  bazaar_merchants: { economicLean: 1.8, socialLean: 2.2 },
  industrial_energy_workers: { economicLean: -1.4, socialLean: 1.0 },
  conservative_clerical_base: { economicLean: -0.4, socialLean: 4.0 },
  azeri_commercial_voters: { economicLean: 0.8, socialLean: 0.6 },
  khorasan_traditionalists: { economicLean: -0.6, socialLean: 3.4 },
  university_youth_cohort: { economicLean: -0.2, socialLean: -2.2 },
  rural_agrarian_households: { economicLean: -1.2, socialLean: 2.8 },
};

const POSITIONS_2027: Record<string, Record<string, DemographicPosition>> = {
  ethnicity: {
    persian_central: { economicLean: 0.2, socialLean: 0.2 },
    azeri_northwestern: { economicLean: 0.6, socialLean: 0.4 },
    khuzestani_gulf: { economicLean: -1.0, socialLean: 1.0 },
    khorasan_eastern: { economicLean: -0.4, socialLean: 2.8 },
  },
  age: {
    young: { economicLean: -0.2, socialLean: -1.8 },
    mid: { economicLean: 0.2, socialLean: 0.0 },
    mature: { economicLean: 0.4, socialLean: 2.2 },
    senior: { economicLean: -0.4, socialLean: 3.6 },
  },
  education: {
    primary_or_below: { economicLean: -1.0, socialLean: 3.4 },
    secondary: { economicLean: -0.2, socialLean: 1.8 },
    vocational: { economicLean: -0.6, socialLean: 1.0 },
    university: { economicLean: 0.6, socialLean: -1.2 },
  },
  income: {
    low: { economicLean: -1.6, socialLean: 2.0 },
    middle: { economicLean: 0.2, socialLean: 0.8 },
    high: { economicLean: 1.8, socialLean: 0.6 },
  },
  urbanization: {
    urban: { economicLean: 0.4, socialLean: -1.0 },
    suburban: { economicLean: 0.2, socialLean: 1.2 },
    rural: { economicLean: -1.0, socialLean: 3.0 },
  },
};

function irCensus(): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(irRegionCensusData2027).map(([regionId, census]) => [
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

/** Iran joins the full simulation in 2027. */
export function getIrModel(era: EraId): CountryLayer1Model | null {
  if (era !== "2027" && era !== "1979") return null;
  return {
    countryId: "IR",
    categoryId: "ir_voterGroups",
    groupIds: [...IR_GROUP_IDS],
    dims: [...IR_LAYER1_DIMS],
    turnoutRates: TURNOUT_RATES,
    positions: POSITIONS_2027,
    composition: COMPOSITION,
    defaultLeans: DEFAULT_LEANS,
    census: era === "1979" ? irRegionCensusData1979 : irCensus(),
  };
}
