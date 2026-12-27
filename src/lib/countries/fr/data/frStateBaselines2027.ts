import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import { toStateMetricBaseline } from "@/lib/seeds/shared/stateMetricBaseline";
import { frStateMetrics2027 } from "./frStateMetrics2027";

/** France region metric baselines (2027) — derived 1:1 from frStateMetrics2027. */
export const frStateBaselines2027: StateMetricBaseline[] =
  frStateMetrics2027.map(toStateMetricBaseline);
export default frStateBaselines2027;
