import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildMetricPresetsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./mxRegionMetricProfiles2027.json";

/**
 * Mexico 2027 metric presets derived from `mxRegionMetricProfiles2027.json`.
 */
export const mxMetricPresets2027: MetricPresetBundle = buildMetricPresetsFromProfiles(profiles);
