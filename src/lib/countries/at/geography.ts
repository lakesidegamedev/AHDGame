import type { CountryGeography } from "../contract";
import { modernRegionalPopulation2027 } from "@/lib/seeds/reference/modernRegionalPopulation2027";
import { atMetricPresets1953 } from "./data/atMetricPresets1953";
import { atMetricPresets2027 } from "./data/atMetricPresets2027";
import { atMetricPresets1991 } from "./data/atMetricPresets1991";
import { atRegions } from "./data/atRegions";
import { atRegions1953 } from "./data/atRegions1953";
import { atStateMetrics } from "./data/atStateMetrics";
import { atRegionCensusData2027 } from "./data/atRegionCensusData2027";
import {
  AT_ADJACENCY_MAP,
  AT_INCOME_ANCHORS,
  AT_CONTINENT,
  AT_ISO_NUMERIC,
  AT_MAP_REGISTRY,
  AT_NPP_CAPITAL_STATE,
  AT_UN_MEMBER_SINCE,
  AT_WORLD_REGION,
} from "./geographyFacts";
import { atRegionCensusData2019 } from "./data/atRegionCensusData2019";
import { atMetricPresets2019 } from "./data/atMetricPresets2019";

/**
 * Where Austria is, and who lives there.
 *
 * ⚠ HEAVY. Every era of census, metric and region data is imported as a value.
 * A registry needing one string should import `./geographyFacts` instead,
 * which has no value imports at all.
 *
 * ⚠ EVERY BUNDLE IS REFERENCED, NEVER INLINED, proven by `===`. Generated
 * copies pass deep equality but create two sources for every region.
 *
 * ⚠ PRESET KEYS COME FROM THE SNAPSHOT. Austria authors 0 census eras, 1
 * metric, 0 anchor and 3 region eras; an unauthored era inherits, and
 * inventing a key would turn a fallback into an authored value.
 */

const regionNames: Record<string, string> = Object.fromEntries(
  atRegions.map((region) => [region._id, region.name])
);

const censusBundles = {
  "2019-default": atRegionCensusData2019,
  "2027-default": atRegionCensusData2027,
};

const metricPresetBundles = {
  "2019-default": atMetricPresets2019,
  "1953-default": atMetricPresets1953,
  "1991-default": atMetricPresets1991,
  "2027-default": atMetricPresets2027,
};

const populationAnchors = {};

const regionBundles = {
  "1953-default": atRegions1953,
  "1979-default": atRegions,
  "2019-default": atRegions,
  "2027-default": modernRegionalPopulation2027("AT", atRegions),
};

export const AT_GEOGRAPHY: CountryGeography = {
  continent: AT_CONTINENT,

  isoNumeric: AT_ISO_NUMERIC,
  unMemberSince: AT_UN_MEMBER_SINCE,
  worldRegion: AT_WORLD_REGION,
  nppCapitalState: AT_NPP_CAPITAL_STATE,
  adjacency: AT_ADJACENCY_MAP,
  regionNames,
  censusBundles,
  populationAnchors,
  metricPresets: metricPresetBundles,
  regionBundles,
  rawMetrics: atStateMetrics,
  mapRegistry: AT_MAP_REGISTRY,
  incomeAnchors: AT_INCOME_ANCHORS,
};
