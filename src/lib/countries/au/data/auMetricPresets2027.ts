import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { auStateMetrics2027 } from "./auStateMetrics2027";

/**
 * Australia 2027 full regional metric presets, derived directly from
 * `auStateMetrics2027` so presets and baseline docs never drift.
 */
export const auMetricPresets2027: MetricPresetBundle =
  stateMetricsToPresetBundle(auStateMetrics2027);
