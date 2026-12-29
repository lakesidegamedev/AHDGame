import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { twStateMetrics1979 } from "./twStateMetrics1979";

/** TW 1979 regional metric presets derived from the authored 1979 metrics. */
export const twMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(twStateMetrics1979);

export default twMetricPresets1979;
