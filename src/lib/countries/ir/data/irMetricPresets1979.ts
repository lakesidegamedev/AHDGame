import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { stateMetricsToPresetBundle } from "@/lib/seeds/shared/stateMetricsToPresetBundle";
import { irStateMetrics1979 } from "./irStateMetrics1979";

/** IR 1979 regional metric presets derived from the authored 1979 metrics. */
export const irMetricPresets1979: MetricPresetBundle =
  stateMetricsToPresetBundle(irStateMetrics1979);

export default irMetricPresets1979;
