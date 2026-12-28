import type { MetricCategoryId, StateMetrics } from "@/lib/db/types/stateMetrics";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

const METRIC_CATEGORIES: readonly MetricCategoryId[] = [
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

/**
 * Flatten authored StateMetrics docs into a MetricPresetBundle so preset
 * tables and baseline docs stay in sync from a single source of truth.
 */
export function stateMetricsToPresetBundle(rows: readonly StateMetrics[]): MetricPresetBundle {
  const bundle: MetricPresetBundle = {};
  for (const row of rows) {
    const entry: Record<string, number> = {};
    for (const cat of METRIC_CATEGORIES) {
      const bucket = row[cat];
      if (!bucket) continue;
      for (const [metricId, metricValue] of Object.entries(bucket)) {
        if (
          metricValue &&
          typeof metricValue === "object" &&
          "value" in metricValue &&
          typeof metricValue.value === "number"
        ) {
          entry[`${cat}.${metricId}`] = metricValue.value;
        }
      }
    }
    bundle[String(row._id)] = entry;
  }
  return bundle;
}
