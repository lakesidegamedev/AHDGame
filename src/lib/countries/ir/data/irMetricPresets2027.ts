import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { buildMetricPresetsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./irRegionMetricProfiles2027.json";

/**
 * Iran 2027 metric presets derived from `irRegionMetricProfiles2027.json`.
 */
export const irMetricPresets2027: MetricPresetBundle = buildMetricPresetsFromProfiles(profiles);
