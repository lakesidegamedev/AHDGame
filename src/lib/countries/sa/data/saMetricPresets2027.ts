import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildMetricPresetsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./saRegionMetricProfiles2027.json";

/**
 * Saudi Arabia 2027 metric presets derived from `saRegionMetricProfiles2027.json`.
 */
export const saMetricPresets2027: MetricPresetBundle = buildMetricPresetsFromProfiles(profiles);
