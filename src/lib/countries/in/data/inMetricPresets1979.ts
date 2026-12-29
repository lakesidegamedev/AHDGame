import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { inStateMetrics1979 } from "./inStateMetrics1979";

/** IN 1979 regional metric presets derived from the authored 1979 metrics. */
export const inMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(inStateMetrics1979);

export default inMetricPresets1979;
