import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { buildStateMetricsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./zaRegionMetricProfiles2027.json";
import { zaRegions2027 } from "./zaRegions2027";

/**
 * South Africa 2027 regional baseline metrics (per-region JSON profiles).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.52 labor-share scaling).
 */
export const zaStateMetrics2027: StateMetrics[] = buildStateMetricsFromProfiles({
  countryId: "ZA",
  regions: zaRegions2027,
  profiles,
  fallbackRegionId: "ZA_GAU",
  laborShare: 0.52,
  incomeRoundUnit: 500,
});

export default zaStateMetrics2027;
