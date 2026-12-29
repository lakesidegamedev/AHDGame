import type { CountryGeography } from "../contract";
import { saMetricPresets2027 } from "./data/saMetricPresets2027";
import { saMetricPresets1979 } from "./data/saMetricPresets1979";
import { saRegionCensusData2027 } from "./data/saRegionCensusData2027";
import { saRegionCensusData1979 } from "./data/saRegionCensusData1979";
import { saRegions2027 } from "./data/saRegions2027";
import { saRegions1979 } from "./data/saRegions1979";
import { saStateMetrics2027 } from "./data/saStateMetrics2027";
import {
  SA_ADJACENCY_MAP,
  SA_CONTINENT,
  SA_INCOME_ANCHORS,
  SA_ISO_NUMERIC,
  SA_MAP_REGISTRY,
  SA_NPP_CAPITAL_STATE,
  SA_REGION_NAMES,
  SA_UN_MEMBER_SINCE,
  SA_WORLD_REGION,
} from "./geographyFacts";

export const SA_GEOGRAPHY: CountryGeography = {
  continent: SA_CONTINENT,
  isoNumeric: SA_ISO_NUMERIC,
  unMemberSince: SA_UN_MEMBER_SINCE,
  worldRegion: SA_WORLD_REGION,
  nppCapitalState: SA_NPP_CAPITAL_STATE,
  adjacency: SA_ADJACENCY_MAP,
  regionNames: SA_REGION_NAMES,
  censusBundles: { "1979-default": saRegionCensusData1979, "2027-default": saRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": saMetricPresets1979, "2027-default": saMetricPresets2027 },
  regionBundles: { "1979-default": saRegions1979, "2027-default": saRegions2027 },
  rawMetrics: saStateMetrics2027,
  mapRegistry: SA_MAP_REGISTRY,
  incomeAnchors: SA_INCOME_ANCHORS,
};
