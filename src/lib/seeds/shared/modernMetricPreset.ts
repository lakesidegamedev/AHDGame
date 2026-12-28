import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";

function flattenProfile(
  countryId: StateMetrics["countryId"],
  national: Omit<StateMetrics, "_id" | "lastUpdated">,
  year: number
): Record<string, number> {
  const profile = withUniformMetricSet({
    _id: `${countryId}_${year}_PROFILE`,
    countryId,
    ...national,
    lastUpdated: new Date(`${year}-01-01T00:00:00.000Z`),
  });
  const flat: Record<string, number> = {};
  for (const [category, metrics] of Object.entries(profile)) {
    if (!metrics || typeof metrics !== "object" || metrics instanceof Date) continue;
    for (const [key, metric] of Object.entries(metrics)) {
      if (
        typeof metric === "object" &&
        metric !== null &&
        "value" in metric &&
        typeof (metric as { value?: unknown }).value === "number"
      ) {
        flat[`${category}.${key}`] = (metric as { value: number }).value;
      }
    }
  }
  return flat;
}

/**
 * Build an era metric-preset overlay for a country with a national profile and
 * per-region absolute tilts. Shared by modern 2019 and 2027 seed bundles.
 */
export function buildMetricPreset(
  countryId: StateMetrics["countryId"],
  regionIds: readonly string[],
  national: Omit<StateMetrics, "_id" | "lastUpdated">,
  tilts: Readonly<Record<string, Readonly<Record<string, number>>>>,
  year: number
): MetricPresetBundle {
  const base = flattenProfile(countryId, national, year);
  return Object.fromEntries(
    regionIds.map((regionId) => [regionId, { ...base, ...(tilts[regionId] ?? {}) }])
  );
}
