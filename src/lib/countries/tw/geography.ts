import type { CountryGeography } from "../contract";
import { twMetricPresets2027 } from "./data/twMetricPresets2027";
import { twMetricPresets1979 } from "./data/twMetricPresets1979";
import { twRegionCensusData2027 } from "./data/twRegionCensusData2027";
import { twRegionCensusData1979 } from "./data/twRegionCensusData1979";
import { twRegions2027 } from "./data/twRegions2027";
import { twRegions1979 } from "./data/twRegions1979";
import { twStateMetrics2027 } from "./data/twStateMetrics2027";
import {
  TW_ADJACENCY_MAP,
  TW_CONTINENT,
  TW_INCOME_ANCHORS,
  TW_ISO_NUMERIC,
  TW_MAP_REGISTRY,
  TW_NPP_CAPITAL_STATE,
  TW_REGION_NAMES,
  TW_WORLD_REGION,
} from "./geographyFacts";

export const TW_GEOGRAPHY: CountryGeography = {
  continent: TW_CONTINENT,
  isoNumeric: TW_ISO_NUMERIC,
  worldRegion: TW_WORLD_REGION,
  nppCapitalState: TW_NPP_CAPITAL_STATE,
  adjacency: TW_ADJACENCY_MAP,
  regionNames: TW_REGION_NAMES,
  censusBundles: { "1979-default": twRegionCensusData1979, "2027-default": twRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": twMetricPresets1979, "2027-default": twMetricPresets2027 },
  regionBundles: { "1979-default": twRegions1979, "2027-default": twRegions2027 },
  rawMetrics: twStateMetrics2027,
  mapRegistry: TW_MAP_REGISTRY,
  incomeAnchors: TW_INCOME_ANCHORS,
};
