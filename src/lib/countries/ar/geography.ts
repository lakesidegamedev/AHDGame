import type { CountryGeography } from "../contract";
import { arMetricPresets2027 } from "./data/arMetricPresets2027";
import { arRegionCensusData2027 } from "./data/arRegionCensusData2027";
import { arRegions2027 } from "./data/arRegions2027";
import { arStateMetrics2027 } from "./data/arStateMetrics2027";
import {
  AR_ADJACENCY_MAP,
  AR_CONTINENT,
  AR_INCOME_ANCHORS,
  AR_ISO_NUMERIC,
  AR_MAP_REGISTRY,
  AR_NPP_CAPITAL_STATE,
  AR_REGION_NAMES,
  AR_UN_MEMBER_SINCE,
  AR_WORLD_REGION,
} from "./geographyFacts";

export const AR_GEOGRAPHY: CountryGeography = {
  continent: AR_CONTINENT,
  isoNumeric: AR_ISO_NUMERIC,
  unMemberSince: AR_UN_MEMBER_SINCE,
  worldRegion: AR_WORLD_REGION,
  nppCapitalState: AR_NPP_CAPITAL_STATE,
  adjacency: AR_ADJACENCY_MAP,
  regionNames: AR_REGION_NAMES,
  censusBundles: { "2027-default": arRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "2027-default": arMetricPresets2027 },
  regionBundles: { "2027-default": arRegions2027 },
  rawMetrics: arStateMetrics2027,
  mapRegistry: AR_MAP_REGISTRY,
  incomeAnchors: AR_INCOME_ANCHORS,
};
