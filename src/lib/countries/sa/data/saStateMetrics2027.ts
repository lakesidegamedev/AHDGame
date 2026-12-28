import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { buildStateMetricsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./saRegionMetricProfiles2027.json";
import { saRegions2027 } from "./saRegions2027";

/**
 * Saudi Arabia 2027 regional baseline metrics (per-region JSON profiles).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.55 labor-share scaling).
 */
export const saStateMetrics2027: StateMetrics[] = buildStateMetricsFromProfiles({
  countryId: "SA",
  regions: saRegions2027,
  profiles,
  fallbackRegionId: "SA_RIY",
  laborShare: 0.55,
  incomeRoundUnit: 100,
});

export default saStateMetrics2027;
