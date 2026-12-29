import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { krStateMetrics1979 } from "./krStateMetrics1979";

/** KR 1979 regional metric presets derived from the authored 1979 metrics. */
export const krMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(krStateMetrics1979);

export default krMetricPresets1979;
