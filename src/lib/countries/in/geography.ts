import type { CountryGeography } from "../contract";
import { inMetricPresets2027 } from "./data/inMetricPresets2027";
import { inMetricPresets1979 } from "./data/inMetricPresets1979";
import { inRegionCensusData2027 } from "./data/inRegionCensusData2027";
import { inRegionCensusData1979 } from "./data/inRegionCensusData1979";
import { inRegions2027 } from "./data/inRegions2027";
import { inRegions1979 } from "./data/inRegions1979";
import { inStateMetrics2027 } from "./data/inStateMetrics2027";
import {
  IN_ADJACENCY_MAP,
  IN_CONTINENT,
  IN_INCOME_ANCHORS,
  IN_ISO_NUMERIC,
  IN_MAP_REGISTRY,
  IN_NPP_CAPITAL_STATE,
  IN_REGION_NAMES,
  IN_UN_MEMBER_SINCE,
  IN_WORLD_REGION,
} from "./geographyFacts";

export const IN_GEOGRAPHY: CountryGeography = {
  continent: IN_CONTINENT,
  isoNumeric: IN_ISO_NUMERIC,
  unMemberSince: IN_UN_MEMBER_SINCE,
  worldRegion: IN_WORLD_REGION,
  nppCapitalState: IN_NPP_CAPITAL_STATE,
  adjacency: IN_ADJACENCY_MAP,
  regionNames: IN_REGION_NAMES,
  censusBundles: { "1979-default": inRegionCensusData1979, "2027-default": inRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": inMetricPresets1979, "2027-default": inMetricPresets2027 },
  regionBundles: { "1979-default": inRegions1979, "2027-default": inRegions2027 },
  rawMetrics: inStateMetrics2027,
  mapRegistry: IN_MAP_REGISTRY,
  incomeAnchors: IN_INCOME_ANCHORS,
};
