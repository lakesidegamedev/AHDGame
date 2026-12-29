import type { CountryGeography } from "../contract";
import { irMetricPresets2027 } from "./data/irMetricPresets2027";
import { irMetricPresets1979 } from "./data/irMetricPresets1979";
import { irRegionCensusData2027 } from "./data/irRegionCensusData2027";
import { irRegionCensusData1979 } from "./data/irRegionCensusData1979";
import { irRegions2027 } from "./data/irRegions2027";
import { irRegions1979 } from "./data/irRegions1979";
import { irStateMetrics2027 } from "./data/irStateMetrics2027";
import {
  IR_ADJACENCY_MAP,
  IR_CONTINENT,
  IR_INCOME_ANCHORS,
  IR_ISO_NUMERIC,
  IR_MAP_REGISTRY,
  IR_NPP_CAPITAL_STATE,
  IR_REGION_NAMES,
  IR_UN_MEMBER_SINCE,
  IR_WORLD_REGION,
} from "./geographyFacts";

export const IR_GEOGRAPHY: CountryGeography = {
  continent: IR_CONTINENT,
  isoNumeric: IR_ISO_NUMERIC,
  unMemberSince: IR_UN_MEMBER_SINCE,
  worldRegion: IR_WORLD_REGION,
  nppCapitalState: IR_NPP_CAPITAL_STATE,
  adjacency: IR_ADJACENCY_MAP,
  regionNames: IR_REGION_NAMES,
  censusBundles: { "1979-default": irRegionCensusData1979, "2027-default": irRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": irMetricPresets1979, "2027-default": irMetricPresets2027 },
  regionBundles: { "1979-default": irRegions1979, "2027-default": irRegions2027 },
  rawMetrics: irStateMetrics2027,
  mapRegistry: IR_MAP_REGISTRY,
  incomeAnchors: IR_INCOME_ANCHORS,
};
