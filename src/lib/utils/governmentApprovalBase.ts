import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import type { MetricCategoryId, StateMetrics } from "@/lib/db/types/stateMetrics";
import type { StateDemographicGroup } from "@/lib/db/types/demographics";
import { isMetricActive } from "@/lib/era/metricCatalog";
import { metricApprovalContribution } from "@/lib/utils/approvalContributionRules";
import { computePopulationWeightedAverage } from "@/lib/politicalEconomy/rules/stateFiscalRules";
import { axisAffinityFor, type AxisAffinity } from "@/lib/utils/metricAxisAffinity";
import { IS_HIGHER_BETTER } from "@/lib/utils/metricScoring";

const CATEGORIES: MetricCategoryId[] = [
  "economic",
  "education",
  "healthcare",
  "infrastructure",
  "publicSafety",
  "environment",
  "social",
  "governance",
  "population",
  "mediaInformation",
];

/** Exclude derived stocks and intermediate signals already counted through other metrics. */
export const APPROVAL_EXCLUDED_METRICS = new Set([
  "budgetBalance",
  "debtToGdp",
  "sexRatio",
  "dependencyRatio",
  "populationGrowth",
  "medianAge",
  // Realized-flow diagnostic readout (§8.2) - surfaced for UI comparison against
  // the policy migrationRate input, not an approval term.
  "realizedMigrationRate",
  // 2027 world readouts: housing pressure reaches voters through the cost of
  // living, and the education index through re-employment after automation.
  "housingPressure",
  "tertiaryAttainment",
  // Surfaced supply-side trend (P1c-1) - redundant with the gdpGrowth it drives;
  // `laborForce` is a raw headcount. Neither is an approval term.
  "potentialGrowth",
  "laborForce",
  // The growth reference Okun and migration measure against (outputTrend.ts):
  // a diagnostic of gdpGrowth's own history, not a separate outcome.
  "trendGrowth",
  // Cyclical sector signal (P1c-2) - an intermediate; the integrated gdpGrowth
  // carries the approval term.
  "sectorGrowth",
  // Dynamic fiscal-growth factors - engine intermediates that compound the tax
  // base; gdpGrowth + medianIncome already carry the economic-performance signal
  // into approval, so scoring these too would double-count.
  "wageGrowth",
  "tradeGrowth",
  // Per-state confidence drivers - they feed sector margins (consumer) and HQ
  // corp valuation (investor), not approval; gdpGrowth/unemployment already carry
  // the economic-performance signal into approval, so scoring these double-counts.
  "consumerConfidence",
  "investorConfidence",
]);

const ERA_ANACHRONISTIC_METRICS_PRE2000 = new Set([
  "broadbandAccess",
  "renewableEnergy",
  "energyTransitionProgress",
  "recyclingRate",
  "carbonEmissions",
]);

const PRE2000_PRESETS = new Set(["1953-default", "1979-default", "1991-default", "1999-default"]);

export function getApprovalExcludedMetrics(preset: string, year?: number | null): Set<string> {
  // The era catalog gates metrics when a live year is available.
  if (year != null && Number.isFinite(year)) return APPROVAL_EXCLUDED_METRICS;
  if (PRE2000_PRESETS.has(preset)) {
    return new Set([...APPROVAL_EXCLUDED_METRICS, ...ERA_ANACHRONISTIC_METRICS_PRE2000]);
  }
  return APPROVAL_EXCLUDED_METRICS;
}

/** Default approval when metrics are missing (used for elections and display). */
export const BASE_APPROVAL = 50;

/** Strength of the electorate ideology weighting applied to each metric. */
export const APPROVAL_AXIS_WEIGHT_K = 1.3;

/**
 * Population-weighted mean over demographic groups of each group's affinity
 * weight for one metric. Returns 1 (neutral) when k=0, there are no groups, or
 * total population is zero - so the weighting is an identity in the degenerate
 * cases (the k=0 golden master). Per-group weights are floored at 0 so an
 * extreme group can zero-out a metric it is hostile to but never invert it.
 */
export function effectiveMetricWeight(
  affinity: AxisAffinity,
  groups: StateDemographicGroup[],
  k: number
): number {
  if (k === 0 || groups.length === 0) return 1;
  if (affinity.econ === 0 && affinity.social === 0) return 1; // universal good
  let popSum = 0;
  let weighted = 0;
  for (const g of groups) {
    const pop = g.population ?? 0;
    if (pop <= 0) continue;
    const w = Math.max(
      0,
      1 + k * ((g.economicLean / 5) * affinity.econ + (g.socialLean / 5) * affinity.social)
    );
    weighted += pop * w;
    popSum += pop;
  }
  return popSum > 0 ? weighted / popSum : 1;
}

/**
 * Compute national averages per category/metric from an array of state metrics.
 * When `populationByState` is provided, averages are population-weighted so
 * small states do not distort the national reference benchmark.
 */
export function computeNationalAveragesFromMetrics(
  allMetrics: StateMetrics[],
  populationByState?: ReadonlyMap<string, number>
): Record<string, Record<string, number>> {
  const averages: Record<string, Record<string, number>> = {};
  for (const category of CATEGORIES) {
    averages[category] = {};
    if (allMetrics.length === 0) continue;
    const metricKeys = [
      ...new Set(allMetrics.flatMap((metrics) => Object.keys((metrics[category] as object) ?? {}))),
    ];
    for (const key of metricKeys) {
      if (populationByState) {
        const weightedRows: Array<{ value: number; population: number }> = [];
        for (const m of allMetrics) {
          const val = (m[category] as Record<string, { value: number }>)?.[key]?.value;
          if (val !== undefined && Number.isFinite(val)) {
            weightedRows.push({
              value: val,
              population: populationByState.get(String(m._id)) ?? 0,
            });
          }
        }
        if (weightedRows.length > 0) {
          averages[category][key] = computePopulationWeightedAverage(weightedRows);
        }
      } else {
        const values = allMetrics
          .map((m) => (m[category] as Record<string, { value: number }>)?.[key]?.value)
          .filter((v): v is number => v !== undefined && Number.isFinite(v));
        if (values.length > 0) {
          averages[category][key] = values.reduce((a, b) => a + b, 0) / values.length;
        }
      }
    }
  }
  return averages;
}

function getMetricValue(
  metrics: StateMetrics,
  category: MetricCategoryId,
  metricId: string
): number | null {
  const cat = metrics[category] as Record<string, { value: number }> | undefined;
  return cat?.[metricId]?.value ?? null;
}

/** Build a flat category→metric→value map from a StateMetrics document. */
export function buildFlatMetrics(
  stateMetrics: StateMetrics
): Record<string, Record<string, number>> {
  const flat: Record<string, Record<string, number>> = {};
  for (const category of CATEGORIES) {
    const catData = stateMetrics[category] as Record<string, { value: number }> | undefined;
    if (!catData) continue;
    flat[category] = {};
    for (const [k, v] of Object.entries(catData)) {
      if (v && typeof v === "object" && "value" in v)
        flat[category][k] = (v as { value: number }).value;
    }
  }
  return flat;
}

/**
 * Pre-modifier state approval score - pure metric-vs-average comparison (0-100).
 * Use calculateStateApproval for the modifier-adjusted final score.
 */
export function computeStateApprovalBase(
  stateMetrics: StateMetrics,
  nationalAverages: Record<string, Record<string, number>>,
  weighting?: { groups: StateDemographicGroup[] },
  worldPreset: string = DEFAULT_SEED_PRESET,
  /** Live year (null while the era flag is off) - gates inactive-metric terms. */
  year: number | null = null,
  directions: Readonly<Record<string, boolean>> = IS_HIGHER_BETTER
): number {
  // P6d: when demographic groups are supplied, each metric's contribution is
  // scaled by how much the state's electorate (its ideological mix) cares about
  // it. With no groups (or k=0) every weight is 1 → the ideology-blind average.
  const groups = weighting?.groups;
  const excluded = getApprovalExcludedMetrics(worldPreset, year);
  let weightedSum = 0;
  let weightTotal = 0;
  for (const category of CATEGORIES) {
    const catData = stateMetrics[category] as Record<string, { value: number }> | undefined;
    if (!catData) continue;
    const avgCat = nationalAverages[category];
    if (!avgCat) continue;
    for (const metricId of Object.keys(catData)) {
      if (excluded.has(metricId)) continue;
      if (!isMetricActive(metricId, stateMetrics.countryId, year)) continue;
      const value = getMetricValue(stateMetrics, category, metricId);
      const avg = avgCat[metricId];
      if (value == null || avg == null || !Number.isFinite(value) || !Number.isFinite(avg))
        continue;
      const higherBetter = directions[metricId] ?? true;
      // Normalize by |avg| so the deviation's SIGN tracks (value − avg) even when
      // the national average is negative (e.g. budgetBalance deficits) - a signed
      // denom would invert a worse deficit into a positive approval term.
      const denom = Math.abs(avg) < 1e-6 ? 1 : Math.abs(avg);
      const pctDiff = (value - avg) / denom;
      const signedDiff = higherBetter ? pctDiff : -pctDiff;
      const contribution = metricApprovalContribution(signedDiff);
      const weight = groups
        ? effectiveMetricWeight(axisAffinityFor(metricId), groups, APPROVAL_AXIS_WEIGHT_K)
        : 1;
      weightedSum += contribution * weight;
      weightTotal += weight;
    }
  }
  if (weightTotal === 0) return BASE_APPROVAL;
  const adjustment = (weightedSum / weightTotal) * 2.5;
  return Math.max(0, Math.min(100, Math.round((BASE_APPROVAL + adjustment) * 10) / 10));
}

/**
 * Pre-modifier national approval - pure metric comparison on flat averages maps (0-100).
 */
export function computeApprovalBaseFromAverages(
  values: Record<string, Record<string, number>>,
  referenceAverages: Record<string, Record<string, number>>,
  worldPreset: string = DEFAULT_SEED_PRESET,
  countryId?: string | null,
  /** Live year (null while the era flag is off) - gates inactive-metric terms. */
  year: number | null = null
): number {
  const excluded = getApprovalExcludedMetrics(worldPreset, year);
  let sum = 0;
  let count = 0;
  for (const category of CATEGORIES) {
    const catValues = values[category];
    const catRef = referenceAverages[category];
    if (!catValues || !catRef) continue;
    for (const metricId of Object.keys(catValues)) {
      if (excluded.has(metricId)) continue;
      if (!isMetricActive(metricId, countryId ?? undefined, year)) continue;
      const value = catValues[metricId];
      const avg = catRef[metricId];
      if (!Number.isFinite(value) || !Number.isFinite(avg)) continue;
      const higherBetter = IS_HIGHER_BETTER[metricId] ?? true;
      // Normalize by |avg| so the deviation's SIGN tracks (value − avg) even when
      // the national average is negative (e.g. budgetBalance deficits) - a signed
      // denom would invert a worse deficit into a positive approval term.
      const denom = Math.abs(avg) < 1e-6 ? 1 : Math.abs(avg);
      const pctDiff = (value - avg) / denom;
      const signedDiff = higherBetter ? pctDiff : -pctDiff;
      sum += metricApprovalContribution(signedDiff);
      count++;
    }
  }
  if (count === 0) return BASE_APPROVAL;
  const adjustment = (sum / count) * 2.5;
  return Math.max(0, Math.min(100, Math.round((BASE_APPROVAL + adjustment) * 10) / 10));
}
