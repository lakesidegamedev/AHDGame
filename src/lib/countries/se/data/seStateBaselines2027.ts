import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import { toStateMetricBaseline } from "@/lib/seeds/shared/stateMetricBaseline";
import { seStateMetrics2027 } from "./seStateMetrics2027";

/** Sweden 2027 metric baselines — derived 1:1 from seStateMetrics2027. */
export const seStateBaselines2027: StateMetricBaseline[] =
  seStateMetrics2027.map(toStateMetricBaseline);

export default seStateBaselines2027;
