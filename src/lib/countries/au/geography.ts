import type { CountryGeography } from "../contract";
import { auMetricPresets2027 } from "./data/auMetricPresets2027";
import { auMetricPresets1979 } from "./data/auMetricPresets1979";
import { auRegionCensusData2027 } from "./data/auRegionCensusData2027";
import { auRegionCensusData1979 } from "./data/auRegionCensusData1979";
import { auRegions2027 } from "./data/auRegions2027";
import { auRegions1979 } from "./data/auRegions1979";
import { auStateMetrics2027 } from "./data/auStateMetrics2027";
import {
  AU_ADJACENCY_MAP,
  AU_CONTINENT,
  AU_INCOME_ANCHORS,
  AU_ISO_NUMERIC,
  AU_MAP_REGISTRY,
  AU_NPP_CAPITAL_STATE,
  AU_REGION_NAMES,
  AU_UN_MEMBER_SINCE,
  AU_WORLD_REGION,
} from "./geographyFacts";

export const AU_GEOGRAPHY: CountryGeography = {
  continent: AU_CONTINENT,
  isoNumeric: AU_ISO_NUMERIC,
  unMemberSince: AU_UN_MEMBER_SINCE,
  worldRegion: AU_WORLD_REGION,
  nppCapitalState: AU_NPP_CAPITAL_STATE,
  adjacency: AU_ADJACENCY_MAP,
  regionNames: AU_REGION_NAMES,
  censusBundles: { "1979-default": auRegionCensusData1979, "2027-default": auRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": auMetricPresets1979, "2027-default": auMetricPresets2027 },
  regionBundles: { "1979-default": auRegions1979, "2027-default": auRegions2027 },
  rawMetrics: auStateMetrics2027,
  mapRegistry: AU_MAP_REGISTRY,
  incomeAnchors: AU_INCOME_ANCHORS,
};
