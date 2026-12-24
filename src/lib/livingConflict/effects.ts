import type { CrisisEffect } from "@/lib/db/types/crisis";
import { toNativeEffectValue } from "@/lib/crises/effectScale";
import { canonicalizeCrisisMetricPath } from "@/lib/crises/rules/metricPath";

/**
 * Compact effect builder for living-conflict definitions. Mirrors the crisis
 * templates' `fx`: author swings as fractions (-0.02 = a 2% swing) and the
 * builder scales them to native metric units. Inflation routes to its dedicated
 * national target, matching the crisis engine. Metric paths are canonicalized
 * so every emitted metric effect lands on a real macro or political-board path.
 */
export function cfx(
  effectType: "flat" | "tick",
  targetType: "metric" | "approval" | "profitMargin",
  metricCategory: string,
  metricField: string,
  swing: number,
  label: string
): CrisisEffect {
  const value = toNativeEffectValue(effectType, swing);
  if (
    targetType === "metric" &&
    (metricCategory === "economy" || metricCategory === "economic") &&
    metricField === "inflation"
  ) {
    return {
      effectType,
      targetType: "inflation",
      metricCategory: null,
      metricField: null,
      value,
      sectorType: null,
      strategyId: null,
      label,
    };
  }
  const canonical =
    targetType === "metric"
      ? canonicalizeCrisisMetricPath(metricCategory, metricField)
      : { category: null, field: null };
  return {
    effectType,
    targetType,
    metricCategory: canonical.category,
    metricField: canonical.field,
    value,
    sectorType: null,
    strategyId: null,
    label,
  };
}
