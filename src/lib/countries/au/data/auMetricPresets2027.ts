import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { auStateMetrics2027 } from "./auStateMetrics2027";

const METRIC_CATEGORIES = [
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
] as const;

function buildBundle(): MetricPresetBundle {
  const bundle: MetricPresetBundle = {};
  for (const row of auStateMetrics2027) {
    const id = String(row._id);
    const entry: Record<string, number> = {};
    for (const cat of METRIC_CATEGORIES) {
      const bucket = row[cat] as unknown as Record<string, { value?: number } | undefined>;
      if (!bucket) continue;
      for (const [metricId, mv] of Object.entries(bucket)) {
        if (typeof mv?.value === "number") {
          entry[`${cat}.${metricId}`] = mv.value;
        }
      }
    }
    bundle[id] = entry;
  }
  return bundle;
}

/**
 * Australia 2027 full regional metric presets, derived directly from
 * `auStateMetrics2027` so presets and baseline docs never drift.
 */
export const auMetricPresets2027: MetricPresetBundle = buildBundle();
