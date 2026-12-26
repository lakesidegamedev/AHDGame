import type { CountryGeography } from "../contract";
import { modernRegionalPopulation2027 } from "@/lib/seeds/reference/modernRegionalPopulation2027";
import { frMetricPresets1953 } from "./data/frMetricPresets1953";
import { frRegionCensusData1953 } from "./data/frRegionCensusData1953";
import { frRegionCensusData1979 } from "./data/frRegionCensusData1979";
import { frRegions } from "./data/frRegions";
import { frRegions1991 } from "./data/frRegions1991";
import { frRegions1953 } from "./data/frRegions1953";
import { frRegions1999 } from "./data/frRegions1999";
import { frRegions2007 } from "./data/frRegions2007";
import { frRegions2019 } from "./data/frRegions2019";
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
 * Preset keys come from the snapshot. France authors 2 census eras, 1 metric
 * era, 0 anchor eras, 4 region eras. Gaps are real: unauthored eras inherit,
 * and adding a key would turn a fallback into an authored value.
 */

const regionNames: Record<string, string> = Object.fromEntries(
  frRegions.map((region) => [region._id, region.name])
);

const censusBundles = {
  "1953-default": frRegionCensusData1953,
  "1979-default": frRegionCensusData1979,
};

const metricPresetBundles = {
  "1953-default": frMetricPresets1953,
};

const populationAnchors = {};

const regionBundles = {
  "1991-default": frRegions1991,
  "1953-default": frRegions1953,
  "1979-default": frRegions,
  "1999-default": frRegions1999,
  "2007-default": frRegions2007,
  "2019-default": frRegions2019,
  "2027-default": modernRegionalPopulation2027("FR", frRegions),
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
