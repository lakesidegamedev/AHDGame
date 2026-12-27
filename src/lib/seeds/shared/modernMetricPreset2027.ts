import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildMetricPreset } from "@/lib/seeds/shared/modernMetricPreset";

/**
 * Build a 2027 metric-preset overlay for a country with a modern national
 * profile and per-region tilts. The returned bundle is keyed by region id.
 */
export function buildModernMetricPreset2027(
  countryId: StateMetrics["countryId"],
  regionIds: readonly string[],
  national: Omit<StateMetrics, "_id" | "lastUpdated">,
  tilts: Readonly<Record<string, Readonly<Record<string, number>>>> = {}
): MetricPresetBundle {
  return buildMetricPreset(countryId, regionIds, national, tilts, 2027);
}
