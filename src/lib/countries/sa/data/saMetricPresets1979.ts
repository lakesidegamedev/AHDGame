import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { saStateMetrics1979 } from "./saStateMetrics1979";

/** SA 1979 regional metric presets derived from the authored 1979 metrics. */
export const saMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(saStateMetrics1979);

export default saMetricPresets1979;
