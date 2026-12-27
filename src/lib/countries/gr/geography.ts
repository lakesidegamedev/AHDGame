import type { CountryGeography } from "../contract";
import { modernRegionalPopulation2027 } from "@/lib/seeds/reference/modernRegionalPopulation2027";
import { grMetricPresets1953 } from "./data/grMetricPresets1953";
import { grMetricPresets2027 } from "./data/grMetricPresets2027";
import { grMetricPresets1991 } from "./data/grMetricPresets1991";
import { grRegions } from "./data/grRegions";
import { grRegions1953 } from "./data/grRegions1953";
import { grStateMetrics } from "./data/grStateMetrics";
import { grRegionCensusData2027 } from "./data/grRegionCensusData2027";
import {
  GR_ADJACENCY_MAP,
  GR_INCOME_ANCHORS,
  GR_CONTINENT,
  GR_ISO_NUMERIC,
  GR_MAP_REGISTRY,
  GR_NPP_CAPITAL_STATE,
  GR_UN_MEMBER_SINCE,
  GR_WORLD_REGION,
} from "./geographyFacts";
import { grRegionCensusData2019 } from "./data/grRegionCensusData2019";
import { grMetricPresets2019 } from "./data/grMetricPresets2019";

/**
 * Where Greece is, and who lives there.
 *
 * HEAVY: imports every census, metric and region era as a VALUE. Use
 * `./geographyFacts` (no value imports) for single strings; repointing a
 * registry here pulls 108 KB into every client bundle that reads it.
 *
 * Bundles must be REFERENCED, never inlined; `===` proves it. Copies pass
 * deep equality and create duplicate sources per region.
 *
 * Preset keys come from the snapshot. Greece authors 0 census eras, 1 metric
 * era, 0 anchor eras, 3 region eras. Gaps are real: unauthored eras inherit,
 * and adding a key would turn a fallback into an authored value.
 */

const regionNames: Record<string, string> = Object.fromEntries(
  grRegions.map((region) => [region._id, region.name])
);

const censusBundles = {
  "2019-default": grRegionCensusData2019,
  "2027-default": grRegionCensusData2027,
};

const metricPresetBundles = {
  "2019-default": grMetricPresets2019,
  "1953-default": grMetricPresets1953,
  "1991-default": grMetricPresets1991,
  "2027-default": grMetricPresets2027,
};

const populationAnchors = {};

const regionBundles = {
  "1953-default": grRegions1953,
  "1979-default": grRegions,
  "2019-default": grRegions,
  "2027-default": modernRegionalPopulation2027("GR", grRegions),
};

export const GR_GEOGRAPHY: CountryGeography = {
  continent: GR_CONTINENT,

  isoNumeric: GR_ISO_NUMERIC,
  unMemberSince: GR_UN_MEMBER_SINCE,
  worldRegion: GR_WORLD_REGION,
  nppCapitalState: GR_NPP_CAPITAL_STATE,
  adjacency: GR_ADJACENCY_MAP,
  regionNames,
  censusBundles,
  populationAnchors,
  metricPresets: metricPresetBundles,
  regionBundles,
  rawMetrics: grStateMetrics,
  mapRegistry: GR_MAP_REGISTRY,
  incomeAnchors: GR_INCOME_ANCHORS,
};
