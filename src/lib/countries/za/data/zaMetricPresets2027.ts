import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildMetricPresetsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./zaRegionMetricProfiles2027.json";

/**
 * South Africa 2027 metric presets derived from `zaRegionMetricProfiles2027.json`.
 */
export const zaMetricPresets2027: MetricPresetBundle = buildMetricPresetsFromProfiles(profiles);
