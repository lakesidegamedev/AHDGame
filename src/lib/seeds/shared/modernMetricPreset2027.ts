import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { withUniformMetricSet } from "@/lib/seeds/shared/uniformStateMetrics";

/** Flatten one modern 2027 national profile into dotted metric paths. */
function flattenProfile(
  countryId: StateMetrics["countryId"],
  national: Omit<StateMetrics, "_id" | "lastUpdated">
): Record<string, number> {
  const profile = withUniformMetricSet({
    _id: `${countryId}_2027_PROFILE`,
    countryId,
    ...national,
    lastUpdated: new Date("2027-01-01T00:00:00.000Z"),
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
 * Build a 2027 metric-preset overlay for a country with a modern national
 * profile and per-region tilts. The returned bundle is keyed by region id.
 */
export function buildModernMetricPreset2027(
  countryId: StateMetrics["countryId"],
  regionIds: readonly string[],
  national: Omit<StateMetrics, "_id" | "lastUpdated">,
  tilts: Readonly<Record<string, Readonly<Record<string, number>>>>
): MetricPresetBundle {
  const base = flattenProfile(countryId, national);
  return Object.fromEntries(
    regionIds.map((regionId) => [regionId, { ...base, ...(tilts[regionId] ?? {}) }])
  );
}
