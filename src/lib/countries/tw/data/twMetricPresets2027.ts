import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { twStateMetrics2027 } from "./twStateMetrics2027";

/**
 * Taiwan 2027 full regional metric presets, derived directly from
 * `twStateMetrics2027` so presets and baseline docs never drift.
 */
export const twMetricPresets2027: MetricPresetBundle =
  stateMetricsToPresetBundle(twStateMetrics2027);
