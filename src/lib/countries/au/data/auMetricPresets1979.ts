import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { auStateMetrics1979 } from "./auStateMetrics1979";

/** AU 1979 regional metric presets derived from the authored 1979 metrics. */
export const auMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(auStateMetrics1979);

export default auMetricPresets1979;
