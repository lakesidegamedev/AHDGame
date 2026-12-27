import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { inStateMetrics2027 } from "./inStateMetrics2027";

/**
 * India 2027 full regional metric presets, derived directly from
 * `inStateMetrics2027` so presets and baseline docs never drift.
 */
export const inMetricPresets2027: MetricPresetBundle =
  stateMetricsToPresetBundle(inStateMetrics2027);
