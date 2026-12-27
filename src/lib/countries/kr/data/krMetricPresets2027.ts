import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { krStateMetrics2027 } from "./krStateMetrics2027";

/**
 * South Korea 2027 full regional metric presets, derived directly from
 * `krStateMetrics2027` so presets and baseline docs never drift.
 */
export const krMetricPresets2027: MetricPresetBundle =
  stateMetricsToPresetBundle(krStateMetrics2027);
