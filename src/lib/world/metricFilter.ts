import type { MetricCategoryId } from "@/lib/db/types/stateMetrics";

/**
 * What the globe is coloured by. Lives here rather than beside the panel so
 * pure URL and highlight rules can depend on the shape without importing a
 * React component.
 */
export type MetricFilter =
  | { type: "none" }
  | { type: "overall" }
  | { type: "category"; categoryId: MetricCategoryId }
  | { type: "metric"; categoryId: MetricCategoryId; metricId: string }
  | { type: "party" }
  | { type: "corps" }
  /** Treaty Blocs, including player-founded poles. See `worldBlocs.ts`. */
  | { type: "blocs" }
  /** Active belligerent overlay powered by `/api/world/diplomacy/map-overlay`. */
  | { type: "wars" }
  /** Active trade embargoes and 2027 investment lockouts overlay. */
  | { type: "sanctions" }
  /** Government foreign/trade/war posture (peaceful → aggressive). */
  | { type: "posture" }
  /** Governing style (democracy, semi-presidential, one-party, monarchy, etc.). */
  | { type: "governingStyle" };
