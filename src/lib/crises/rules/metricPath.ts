import { getMetricDefinition } from "@/lib/constants/metricDefinitions";
import type { MetricCategoryId } from "@/lib/db/types/stateMetrics";
import { isMacroMetricPath } from "@/lib/macroMetrics/paths";
import { ADAPTER_TIER1 } from "@/lib/politicalLegislation/marginAdapter";
import { SECTOR_SIGNAL_MAX, SECTOR_SIGNAL_MIN } from "@/lib/turn/gdpGrowth";

/**
 * Canonical mapping from legacy/shorthand crisis metric paths to real
 * macroMetrics or political-board-adapted paths.
 */
export const CRISIS_METRIC_ALIASES: Record<string, { category: string; field: string }> = {
  "economy.gdp": { category: "economic", field: "gdpGrowth" },
  "economy.gdpGrowth": { category: "economic", field: "gdpGrowth" },
  "economy.unemployment": { category: "economic", field: "unemploymentRate" },
  "economy.consumerConfidence": { category: "economic", field: "consumerConfidence" },
  "economy.investorConfidence": { category: "economic", field: "investorConfidence" },
  "economy.exports": { category: "economic", field: "tradeBalance" },
  "economy.realWages": { category: "economic", field: "medianIncome" },
  "economy.renewableShare": { category: "environment", field: "renewableEnergy" },
  "economy.foodPrices": { category: "economic", field: "costOfLiving" },
  "economy.housing": { category: "economic", field: "propertyValueIndex" },
  "infrastructure.damage": { category: "infrastructure", field: "infrastructureInvestmentGap" },
  "infrastructure.power": { category: "infrastructure", field: "powerGridReliability" },
  "publicsafety.confidence": { category: "publicSafety", field: "publicSafetyConfidence" },
  "society.publicHealth": { category: "healthcare", field: "publicHealthPreparedness" },
  "society.democraticHealth": { category: "governance", field: "publicTrust" },
};

export function canonicalizeCrisisMetricPath(
  category: string,
  field: string
): { category: string; field: string } {
  return CRISIS_METRIC_ALIASES[`${category}.${field}`] ?? { category, field };
}

/**
 * Resolve authored crisis metrics to the channel owned by the metric engine.
 *
 * `bounds` is set when the resolved channel has no metric definition of its
 * own. `sectorGrowth` is an engine node, not a catalog metric, so without it
 * the crisis clamp fell back to the 0..100 default and floored every GDP shock
 * at zero growth: a region already below zero was lifted to zero by a negative
 * shock instead of pushed further down.
 */
export function resolveCrisisMetricPath(
  category: string,
  field: string
): {
  category: string;
  field: string;
  bounds?: readonly [number, number];
} {
  const canonical = canonicalizeCrisisMetricPath(category, field);
  if (canonical.category === "economic" && canonical.field === "gdpGrowth") {
    return {
      category: canonical.category,
      field: "sectorGrowth",
      bounds: [SECTOR_SIGNAL_MIN, SECTOR_SIGNAL_MAX],
    };
  }
  return canonical;
}

/**
 * True when `(category, field)` resolves to a real, writable destination:
 * either a defined macroMetrics channel or a political metric mapped in
 * `ADAPTER_TIER1` with a registered metric definition.
 */
export function isValidCrisisMetricPath(
  category: string | null | undefined,
  field: string | null | undefined
): boolean {
  if (!category || !field) return false;
  const resolved = resolveCrisisMetricPath(category, field);
  const fullPath = `${resolved.category}.${resolved.field}`;
  if (isMacroMetricPath(fullPath)) {
    if (resolved.bounds) return true;
    return Boolean(getMetricDefinition(resolved.category as MetricCategoryId, resolved.field));
  }
  return (
    Boolean(ADAPTER_TIER1[fullPath]) &&
    Boolean(getMetricDefinition(resolved.category as MetricCategoryId, resolved.field))
  );
}
