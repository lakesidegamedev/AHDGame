import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { buildStateMetricsFromProfiles } from "@/lib/countries/rules/regionMetricProfiles2027";
import profiles from "./mxRegionMetricProfiles2027.json";
import { mxRegions2027 } from "./mxRegions2027";

/**
 * Mexico 2027 regional baseline metrics (per-region JSON profiles).
 * Median income is derived from each macro-region's authored GDP and
 * population (0.52 labor-share scaling).
 */
export const mxStateMetrics2027: StateMetrics[] = buildStateMetricsFromProfiles({
  countryId: "MX",
  regions: mxRegions2027,
  profiles,
  fallbackRegionId: "MX_CEN",
  laborShare: 0.52,
  incomeRoundUnit: 500,
});

export default mxStateMetrics2027;
