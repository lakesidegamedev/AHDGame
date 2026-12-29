import type { CountryGeography } from "../contract";
import { mxMetricPresets2027 } from "./data/mxMetricPresets2027";
import { mxMetricPresets1979 } from "./data/mxMetricPresets1979";
import { mxRegionCensusData2027 } from "./data/mxRegionCensusData2027";
import { mxRegionCensusData1979 } from "./data/mxRegionCensusData1979";
import { mxRegions2027 } from "./data/mxRegions2027";
import { mxRegions1979 } from "./data/mxRegions1979";
import { mxStateMetrics2027 } from "./data/mxStateMetrics2027";
import {
  MX_ADJACENCY_MAP,
  MX_CONTINENT,
  MX_INCOME_ANCHORS,
  MX_ISO_NUMERIC,
  MX_MAP_REGISTRY,
  MX_NPP_CAPITAL_STATE,
  MX_REGION_NAMES,
  MX_UN_MEMBER_SINCE,
  MX_WORLD_REGION,
} from "./geographyFacts";

export const MX_GEOGRAPHY: CountryGeography = {
  continent: MX_CONTINENT,
  isoNumeric: MX_ISO_NUMERIC,
  unMemberSince: MX_UN_MEMBER_SINCE,
  worldRegion: MX_WORLD_REGION,
  nppCapitalState: MX_NPP_CAPITAL_STATE,
  adjacency: MX_ADJACENCY_MAP,
  regionNames: MX_REGION_NAMES,
  censusBundles: { "1979-default": mxRegionCensusData1979, "2027-default": mxRegionCensusData2027 },
  populationAnchors: {},
  metricPresets: { "1979-default": mxMetricPresets1979, "2027-default": mxMetricPresets2027 },
  regionBundles: { "1979-default": mxRegions1979, "2027-default": mxRegions2027 },
  rawMetrics: mxStateMetrics2027,
  mapRegistry: MX_MAP_REGISTRY,
  incomeAnchors: MX_INCOME_ANCHORS,
};
