import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { buildStateMetricsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./irRegionMetricProfiles2027.json";
import { irRegions2027 } from "./irRegions2027";

/**
 * Iran 2027 regional baseline metrics (per-region JSON profiles).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.55 labor-share scaling).
 */
export const irStateMetrics2027: StateMetrics[] = buildStateMetricsFromProfiles({
  countryId: "IR",
  regions: irRegions2027,
  profiles,
  fallbackRegionId: "IR_TEH",
  laborShare: 0.55,
  incomeRoundUnit: 100_000,
});

export default irStateMetrics2027;
