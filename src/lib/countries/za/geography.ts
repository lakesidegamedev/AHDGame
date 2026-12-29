import type { CountryGeography } from "../contract";
import { zaMetricPresets2027 } from "./data/zaMetricPresets2027";
import { zaMetricPresets1979 } from "./data/zaMetricPresets1979";
import { zaRegionCensusData2027 } from "./data/zaRegionCensusData2027";
import { zaRegionCensusData1979 } from "./data/zaRegionCensusData1979";
import { zaRegions2027 } from "./data/zaRegions2027";
import { zaRegions1979 } from "./data/zaRegions1979";
import { zaStateMetrics2027 } from "./data/zaStateMetrics2027";
import {
  ZA_ADJACENCY_MAP,
  ZA_CONTINENT,
  ZA_INCOME_ANCHORS,
  ZA_ISO_NUMERIC,
  ZA_MAP_REGISTRY,
  ZA_NPP_CAPITAL_STATE,
  ZA_REGION_NAMES,
  ZA_UN_MEMBER_SINCE,
  ZA_WORLD_REGION,
} from "./geographyFacts";

export const ZA_GEOGRAPHY: CountryGeography = {
  continent: ZA_CONTINENT,
  isoNumeric: ZA_ISO_NUMERIC,
  unMemberSince: ZA_UN_MEMBER_SINCE,
  worldRegion: ZA_WORLD_REGION,
  nppCapitalState: ZA_NPP_CAPITAL_STATE,
  adjacency: ZA_ADJACENCY_MAP,
  regionNames: ZA_REGION_NAMES,
  censusBundles: { "1979-default": zaRegionCensusData1979, "2027-default": zaRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": zaMetricPresets1979, "2027-default": zaMetricPresets2027 },
  regionBundles: { "1979-default": zaRegions1979, "2027-default": zaRegions2027 },
  rawMetrics: zaStateMetrics2027,
  mapRegistry: ZA_MAP_REGISTRY,
  incomeAnchors: ZA_INCOME_ANCHORS,
};
