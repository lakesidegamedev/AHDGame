import type { CountryLayer1Model } from "@/lib/seeds/international/types";
import type { EraId } from "@/lib/seeds/presetSelector";
import {
  EASTERN_BLOC_COMPOSITION,
  EASTERN_BLOC_GROUP_IDS,
  easternBlocEraKey,
  makeEasternBlocModel,
} from "@/lib/seeds/shared/easternBlocModel";
import { uaRegionCensusData } from "@/lib/seeds/ua/uaRegionCensusData";
import { uaRegionCensusData1953 } from "@/lib/seeds/ua/uaRegionCensusData1953";
import { ukrRegionCensusData2027 } from "@/lib/countries/ukr/data/ukrRegionCensusData2027";

import { censusRecords } from "@/lib/seeds/international/convertLayer1Census";

const ERA_CENSUS: Record<"1953" | "1979", CountryLayer1Model["census"]> = {
  "1953": censusRecords(uaRegionCensusData1953),
  "1979": censusRecords(uaRegionCensusData),
};

/**
 * Ukraine Layer-1 model - standard planned-economy archetypes over the era's own
 * census. Two authored eras (1953 / 1979); post-Soviet eras never seed this
 * country, so anything else resolves to the 1979 bundle.
 */
const MODERN_TURNOUT_RATES: CountryLayer1Model["turnoutRates"] = {
  ethnicity: { ukrainian: 65, russian: 58, other: 55 },
  age: { young: 52, mid: 64, mature: 68, senior: 62 },
  education: { primary_or_below: 52, secondary: 62, vocational: 64, university: 74 },
  income: { low: 54, middle: 64, high: 74 },
  urbanization: { urban: 66, suburban: 62, rural: 58 },
};

const MODERN_POSITIONS: Record<
  string,
  Record<string, { economicLean: number; socialLean: number }>
> = {
  ethnicity: {
    ukrainian: { economicLean: 0, socialLean: 1 },
    russian: { economicLean: -1, socialLean: 0.5 },
    other: { economicLean: 0, socialLean: 0 },
  },
  age: {
    young: { economicLean: 0, socialLean: -1 },
    mid: { economicLean: 0.5, socialLean: 0 },
    mature: { economicLean: 0.5, socialLean: 1 },
    senior: { economicLean: -0.5, socialLean: 1.5 },
  },
  education: {
    primary_or_below: { economicLean: -1, socialLean: 1 },
    secondary: { economicLean: 0, socialLean: 0.5 },
    vocational: { economicLean: -0.5, socialLean: 0.5 },
    university: { economicLean: 1, socialLean: -1 },
  },
  income: {
    low: { economicLean: -2, socialLean: 0.5 },
    middle: { economicLean: 0, socialLean: 0 },
    high: { economicLean: 2.5, socialLean: 0 },
  },
  urbanization: {
    urban: { economicLean: 0.5, socialLean: -0.5 },
    suburban: { economicLean: 0, socialLean: 0 },
    rural: { economicLean: -1, socialLean: 1.5 },
  },
};

function getUaModernModel(): CountryLayer1Model {
  return {
    countryId: "UKR",
    categoryId: "ua_voterGroups",
    groupIds: [...EASTERN_BLOC_GROUP_IDS],
    dims: ["ethnicity", "age", "education", "income", "urbanization"],
    turnoutRates: MODERN_TURNOUT_RATES,
    positions: MODERN_POSITIONS,
    composition: EASTERN_BLOC_COMPOSITION,
    defaultLeans: {
      party_nomenklatura: { economicLean: 1, socialLean: 0.5 },
      industrial_worker: { economicLean: -1, socialLean: 0.5 },
      collective_farmer: { economicLean: -1, socialLean: 1.5 },
      intelligentsia: { economicLean: 1, socialLean: -1 },
      religious_traditional: { economicLean: 0, socialLean: 2 },
      youth: { economicLean: 0, socialLean: -1 },
    },
    census: censusRecords(ukrRegionCensusData2027),
  };
}

export function getUaModel(era: EraId): CountryLayer1Model {
  if (era === "2027") return getUaModernModel();
  const key = easternBlocEraKey(era);
  return makeEasternBlocModel(
    "UKR",
    "ua_voterGroups",
    ["ukrainian", "russian", "other"],
    ERA_CENSUS[key],
    era
  );
}
