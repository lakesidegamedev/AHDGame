/**
 * SP4 hybrid political approval model (political-consumers spec §2).
 *
 * Pure math over a national/regional political-metrics board:
 *   component = 0.7 × scaled(objective) + 0.3 × scaled(affinity)
 * where the affinity term weights each family by the electorate's ideological
 * distance to the family's lean. This is the one place metric leans are
 * consumed as mechanics; lean is ASSOCIATION, never quality, so it shapes who
 * CARES about a metric, not whether the metric is good.
 *
 * No db imports; async loading lives in politicalApprovalProvider.ts.
 */

import {
  NATIONAL_BASELINES_1991,
  OPENING_POLITICAL_APPROVAL_1991,
} from "@/lib/politicalMetrics/seeds/nationalBaselines1991";
import type { PoliticalMetricsCountryId } from "@/lib/politicalMetrics/types";
import { overallScore } from "@/lib/politicalMetrics/aggregate";
import { POLITICAL_METRIC_FAMILIES } from "@/lib/politicalMetrics/families";
import type { PoliticalLean, PoliticalMetricId } from "@/lib/politicalMetrics/types";
import { NON_PLAYABLE_APPROVAL_NEUTRALS } from "@/lib/politicalMetrics/seeds/approvalNeutrals";
import modeledNeutrals1979 from "@/lib/politicalMetrics/seeds/modeledApprovalNeutrals1979.json";
import modeledNeutrals2027 from "@/lib/politicalMetrics/seeds/modeledApprovalNeutrals2027.json";

export const APPROVAL_OBJECTIVE_WEIGHT = 0.7;
export const APPROVAL_AFFINITY_WEIGHT = 0.3;

/**
 * Board score at which the approval component is zero, per country.
 * CALIBRATED to each country's day-one 1953 seed board so cutover does not
 * lurch approval: values are the 0.7*objective + 0.3*affinity(0) blend of
 * NATIONAL_BASELINES_1953. A per-country intercept reproduces the legacy
 * RELATIVE model's day-one neutrality.
 */
export const APPROVAL_NEUTRAL_SCORE: Record<string, number> = {
  // Legacy playable calibration remains unchanged outside the explicit 1991
  // opening below. Existing eras retain their original intercepts.
  US: 64.92,
  UK: 63.06,
  RU: 58.91,
  DD: 55.0, // section 2 calibration: 70/30 blend of the authored DD 1953 board
  DE: 55.21,
  JP: 48.02,
  CN: 35.16,
};

/**
 * The intercept for a country, or a thrown error.
 *
 * Non-playables resolve from the derived per-preset table because their board
 * is per-preset: reusing one intercept across eras would lurch approval in
 * every era but the one it was measured in.
 *
 * Never defaults. A missing intercept means the country was routed without a
 * calibrated neutral; any fallback would silently shift every region's
 * approval, which is the exact lurch this function prevents. Fail loudly.
 */
export function approvalNeutralFor(countryId: string, presetId?: string | null): number {
  const cc = countryId as PoliticalMetricsCountryId;
  const opening = OPENING_POLITICAL_APPROVAL_1991[cc];
  if (presetId === "1991-default" && opening != null) {
    const values = NATIONAL_BASELINES_1991[cc];
    const openingScore =
      APPROVAL_OBJECTIVE_WEIGHT * objectiveScore(values) +
      APPROVAL_AFFINITY_WEIGHT * affinityScore(values, 0);
    return openingScore - (opening - 50) / APPROVAL_POINTS_PER_SCORE;
  }
  const authored = APPROVAL_NEUTRAL_SCORE[countryId];
  if (Number.isFinite(authored)) return authored;
  const derived =
    presetId === "2027-default"
      ? (modeledNeutrals2027 as Readonly<Record<string, number>>)[countryId]
      : presetId
        ? (NON_PLAYABLE_APPROVAL_NEUTRALS[presetId]?.[countryId] ??
          (presetId === "1979-default"
            ? (modeledNeutrals1979 as Readonly<Record<string, number>>)[countryId]
            : undefined))
        : undefined;
  if (Number.isFinite(derived)) return derived as number;
  throw new Error(
    `No APPROVAL_NEUTRAL_SCORE calibrated for country ${countryId} at preset ${presetId ?? "(none)"}`
  );
}

export const APPROVAL_POINTS_PER_SCORE = 0.5;

/**
 * A region's electorate lean: straight average of the cached SSOT lean pair
 * (maintained by demographicEffects; see getStateLean). Deliberate departures
 * from getStateLean (spec §2): both axes average (affinity measures overall
 * ideological distance, not the dominant-axis partisan label), and missing
 * caches mean 0 / flat model (never the 2020-election-margin display
 * fallback). Clamped to the −5..+5 lean scale.
 */
export function electorateLean(state: {
  cachedEconomicLean?: number | null;
  cachedSocialLean?: number | null;
}): number {
  const econ = state.cachedEconomicLean;
  const social = state.cachedSocialLean;
  if (typeof econ !== "number" || typeof social !== "number") return 0;
  if (!Number.isFinite(econ) || !Number.isFinite(social)) return 0;
  return Math.max(-5, Math.min(5, (econ + social) / 2));
}

/** 1 at zero ideological distance, 0 at the maximum (10); lean-0 metrics floor at 0.5. */
export function metricAffinity(electorate: number, lean: PoliticalLean): number {
  return Math.max(0, Math.min(1, 1 - Math.abs(electorate - lean) / 10));
}

/** Mean of the nine category means (0..100); the flat, ideology-blind read. */
export function objectiveScore(values: Record<PoliticalMetricId, number>): number {
  return overallScore(values);
}

/** Affinity-weighted mean over all 63 families (0..100). */
export function affinityScore(
  values: Record<PoliticalMetricId, number>,
  electorate: number
): number {
  let weighted = 0;
  let weightSum = 0;
  for (const family of POLITICAL_METRIC_FAMILIES) {
    const affinity = metricAffinity(electorate, family.lean);
    weighted += affinity * (values[family.id] ?? 0);
    weightSum += affinity;
  }
  // weightSum > 0 always: lean-0 families carry affinity >= 0.5 for any
  // electorate in the -5..+5 range (the "starving is unpopular" floor).
  return weightSum > 0 ? weighted / weightSum : 0;
}

/**
 * The metric-driven approval component (points around the surface's base
 * approval; negative = disapproval pressure). Hybrid 70/30 per spec §2.
 */
export function approvalComponent(
  values: Record<PoliticalMetricId, number>,
  electorate: number,
  countryId: string,
  presetId?: string | null
): number {
  const neutral = approvalNeutralFor(countryId, presetId);
  const scaled = (score: number) => (score - neutral) * APPROVAL_POINTS_PER_SCORE;
  return (
    APPROVAL_OBJECTIVE_WEIGHT * scaled(objectiveScore(values)) +
    APPROVAL_AFFINITY_WEIGHT * scaled(affinityScore(values, electorate))
  );
}
