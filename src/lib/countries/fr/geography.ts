import type { CountryGeography } from "../contract";
import { frMetricPresets1953 } from "./data/frMetricPresets1953";
import { frRegionCensusData1953 } from "./data/frRegionCensusData1953";
import { frRegionCensusData1979 } from "./data/frRegionCensusData1979";
import { frRegionCensusData2027 } from "./data/frRegionCensusData2027";
import { frRegions } from "./data/frRegions";
import { frRegions1991 } from "./data/frRegions1991";
import { frRegions1953 } from "./data/frRegions1953";
import { frRegions2027 } from "./data/frRegions2027";
import { frStateMetrics } from "./data/frStateMetrics";
import {
  FR_ADJACENCY_MAP,
  FR_INCOME_ANCHORS,
  FR_CONTINENT,
  FR_ISO_NUMERIC,
  FR_MAP_REGISTRY,
  FR_NPP_CAPITAL_STATE,
  FR_UN_MEMBER_SINCE,
  FR_WORLD_REGION,
} from "./geographyFacts";
import { frRegionCensusData2019 } from "./data/frRegionCensusData2019";
import { frMetricPresets2019 } from "./data/frMetricPresets2019";

/**
 * Where France is, and who lives there.
 *
 * HEAVY: imports every census, metric and region era as a VALUE. Use
 * `./geographyFacts` (no value imports) for single strings; repointing a
 * registry here pulls 108 KB into every client bundle that reads it.
 *
 * Bundles must be REFERENCED, never inlined; `===` proves it. Copies pass
 * deep equality and create duplicate sources per region.
 *
 * Preset keys come from the snapshot plus the authored 2027 continuity bundle.
 * France authors 3 census eras, 1 metric era, 0 anchor eras, 5 region eras.
 * Gaps are real: unauthored eras inherit, and adding a key would turn a
 * fallback into an authored value.
 */

const regionNames: Record<string, string> = Object.fromEntries(
  frRegions.map((region) => [region._id, region.name])
);

const censusBundles = {
  "2019-default": frRegionCensusData2019,
  "1953-default": frRegionCensusData1953,
  "1979-default": frRegionCensusData1979,
  "2027-default": frRegionCensusData2027,
};

const metricPresetBundles = {
  "2019-default": frMetricPresets2019,
  "1953-default": frMetricPresets1953,
};

const populationAnchors = {};

const regionBundles = {
  "1991-default": frRegions1991,
  "1953-default": frRegions1953,
  "1979-default": frRegions,
  "2019-default": frRegions,
  "2027-default": frRegions2027,
};

export const FR_GEOGRAPHY: CountryGeography = {
  continent: FR_CONTINENT,

  isoNumeric: FR_ISO_NUMERIC,
  unMemberSince: FR_UN_MEMBER_SINCE,
  worldRegion: FR_WORLD_REGION,
  nppCapitalState: FR_NPP_CAPITAL_STATE,
  adjacency: FR_ADJACENCY_MAP,
  regionNames,
  censusBundles,
  populationAnchors,
  metricPresets: metricPresetBundles,
  regionBundles,
  rawMetrics: frStateMetrics,
  mapRegistry: FR_MAP_REGISTRY,
  incomeAnchors: FR_INCOME_ANCHORS,
};
