import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import { toStateMetricBaseline } from "@/lib/seeds/shared/stateMetricBaseline";
import { brStateMetrics2027 } from "./brStateMetrics2027";

/** Brazil macro-region metric baselines (2027) — derived 1:1 from brStateMetrics2027. */
export const brStateBaselines2027: StateMetricBaseline[] =
  brStateMetrics2027.map(toStateMetricBaseline);
export default brStateBaselines2027;
