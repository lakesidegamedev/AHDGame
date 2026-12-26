import type { CountryGeography } from "../contract";
import { modernRegionalPopulation2027 } from "@/lib/seeds/reference/modernRegionalPopulation2027";
import { atMetricPresets1953 } from "./data/atMetricPresets1953";
import { atMetricPresets1991 } from "./data/atMetricPresets1991";
import { atRegions } from "./data/atRegions";
import { atRegions1953 } from "./data/atRegions1953";
import { atRegions1999 } from "./data/atRegions1999";
import { atRegions2007 } from "./data/atRegions2007";
import { atRegions2019 } from "./data/atRegions2019";
import { atStateMetrics } from "./data/atStateMetrics";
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

const censusBundles = {};

const metricPresetBundles = {
  "1953-default": atMetricPresets1953,
  "1991-default": atMetricPresets1991,
};

const populationAnchors = {};

const regionBundles = {
  "1953-default": atRegions1953,
  "1979-default": atRegions,
  "1999-default": atRegions1999,
  "2007-default": atRegions2007,
  "2019-default": atRegions2019,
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
