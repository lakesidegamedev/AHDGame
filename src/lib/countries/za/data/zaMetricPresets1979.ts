import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { zaStateMetrics1979 } from "./zaStateMetrics1979";

/** ZA 1979 regional metric presets derived from the authored 1979 metrics. */
export const zaMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(zaStateMetrics1979);

export default zaMetricPresets1979;
