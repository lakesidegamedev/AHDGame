import {
  getInitialNationalBudgetsForPreset,
  getNationalBudgetSeedConfigsForPreset,
} from "@/lib/seeds/reference/budgets";
import { getRegionMetricPresets, applyMetricPresetToMetrics } from "@/lib/seeds/metricPresets";
import { getUaSeedConfig } from "@/lib/countries/ukr/data/uaSeed";
import { getBlrSeedConfig } from "@/lib/countries/blr/data/blrSeed";
import { getBalSeedConfig } from "@/lib/countries/bal/data/balSeed";
import { ruStateMetrics } from "./ruStateMetrics";
import { buildColdWarEconomicSnapshot } from "./coldWarEconomicSnapshot";
import type { ColdWarRepublicPreset } from "./coldWarRepublicPresets";

/** Gather the exact economic seed sources without applying a merge policy. */
export function buildAuthoredColdWarEconomicSnapshot(preset: ColdWarRepublicPreset) {
  const national = getInitialNationalBudgetsForPreset(preset);
  const price = (id: string) => {
    const value = national.find((row) => row.countryId === id)?.economicFactors.householdPriceIndex;
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error(`Missing price index: ${id}`);
    return value;
  };
  return buildColdWarEconomicSnapshot(preset, getNationalBudgetSeedConfigsForPreset(preset), {
    RU: {
      metrics: ruStateMetrics.map((row) => {
        const overlay = getRegionMetricPresets("RU", String(row._id), preset);
        return {
          ...(overlay ? applyMetricPresetToMetrics(row, overlay) : row),
          lastUpdated: new Date(0),
        };
      }),
      householdPriceIndex: price("RU"),
    },
    UKR: {
      metrics: getUaSeedConfig(preset).metrics.map((metric) => ({
        ...metric,
        lastUpdated: new Date(0),
      })),
      householdPriceIndex: price("UKR"),
    },
    BLR: {
      metrics: getBlrSeedConfig(preset).metrics.map((metric) => ({
        ...metric,
        lastUpdated: new Date(0),
      })),
      householdPriceIndex: price("BLR"),
    },
    BAL: {
      metrics: getBalSeedConfig(preset).metrics.map((metric) => ({
        ...metric,
        lastUpdated: new Date(0),
      })),
      householdPriceIndex: price("BAL"),
    },
  });
}
