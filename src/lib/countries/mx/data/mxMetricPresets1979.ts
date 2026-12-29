import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { mxStateMetrics1979 } from "./mxStateMetrics1979";

/** MX 1979 regional metric presets derived from the authored 1979 metrics. */
export const mxMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(mxStateMetrics1979);

export default mxMetricPresets1979;
