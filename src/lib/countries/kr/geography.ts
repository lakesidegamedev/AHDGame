import type { CountryGeography } from "../contract";
import { krMetricPresets2027 } from "./data/krMetricPresets2027";
import { krMetricPresets1979 } from "./data/krMetricPresets1979";
import { krRegionCensusData2027 } from "./data/krRegionCensusData2027";
import { krRegionCensusData1979 } from "./data/krRegionCensusData1979";
import { krRegions2027 } from "./data/krRegions2027";
import { krRegions1979 } from "./data/krRegions1979";
import { krStateMetrics2027 } from "./data/krStateMetrics2027";
import {
  KR_ADJACENCY_MAP,
  KR_CONTINENT,
  KR_INCOME_ANCHORS,
  KR_ISO_NUMERIC,
  KR_MAP_REGISTRY,
  KR_NPP_CAPITAL_STATE,
  KR_REGION_NAMES,
  KR_UN_MEMBER_SINCE,
  KR_WORLD_REGION,
} from "./geographyFacts";

export const KR_GEOGRAPHY: CountryGeography = {
  continent: KR_CONTINENT,
  isoNumeric: KR_ISO_NUMERIC,
  unMemberSince: KR_UN_MEMBER_SINCE,
  worldRegion: KR_WORLD_REGION,
  nppCapitalState: KR_NPP_CAPITAL_STATE,
  adjacency: KR_ADJACENCY_MAP,
  regionNames: KR_REGION_NAMES,
  censusBundles: { "1979-default": krRegionCensusData1979, "2027-default": krRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": krMetricPresets1979, "2027-default": krMetricPresets2027 },
  regionBundles: { "1979-default": krRegions1979, "2027-default": krRegions2027 },
  rawMetrics: krStateMetrics2027,
  mapRegistry: KR_MAP_REGISTRY,
  incomeAnchors: KR_INCOME_ANCHORS,
};
