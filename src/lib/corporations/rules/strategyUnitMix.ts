import type { CommodityType } from "@/lib/constants/commodities";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { applyExtractionIntensityRebalance } from "@/lib/extraction/rules/extractionRebalance";
import { applyPrecursorRecipePull } from "@/lib/market/producerMarket/consumerEconomyRules";
import { producerRecipe } from "@/lib/market/producerMarket/recipeRules";
import { STORE_THROUGHPUT_BASIS } from "@/lib/stores/rules/storeRules";

/** World settings the turn uses to build a site recipe. */
export interface StrategyRecipeSettings {
  currentTurn: number;
  consumerShare: number;
  rebalanceShare: number;
  hardwareInputReliefStartTurn: number | null;
}

type UnitRates = Partial<Record<CommodityType, number>>;

/**
 * Units used and made per 100 units of output. Catalog strategy rates are money
 * shares, so they go through the same recipe steps the turn applies.
 * Site upgrades and shortages are not included.
 */
export function strategyUnitMix(
  sectorType: string,
  strategyId: string,
  preset: string,
  settings: StrategyRecipeSettings
): { inputs: UnitRates; outputs: UnitRates } {
  const rates = getEffectiveStrategyRates(
    sectorType,
    strategyId,
    null,
    null,
    settings.currentTurn,
    preset,
    settings.hardwareInputReliefStartTurn,
    { advertisingInput: true }
  );
  const supply = sectorType === "retail" ? { ...STORE_THROUGHPUT_BASIS } : rates.supply;
  if (!Object.values(supply).some((rate) => (rate ?? 0) > 0)) return { inputs: {}, outputs: {} };
  let demand = rates.demand;
  if (settings.consumerShare > 0) {
    demand = applyPrecursorRecipePull(sectorType, demand, settings.consumerShare);
  }
  if (settings.rebalanceShare > 0) {
    demand = applyExtractionIntensityRebalance(sectorType, demand, settings.rebalanceShare, supply);
  }
  const recipe = producerRecipe({ supply, demand, eraUnitScale: 1 });
  const per100 = (rows: typeof recipe.inputs): UnitRates =>
    Object.fromEntries(rows.map((row) => [row.commodity, row.unitsPerOutput * 100]));
  // A store handles goods but makes none.
  const outputs = sectorType === "retail" ? {} : per100(recipe.outputs);
  return { inputs: per100(recipe.inputs), outputs };
}

/** Keeps small ingredients visible instead of rounding them to zero. */
export function formatUnitsPer100(units: number): string {
  if (!(units > 0)) return "0";
  if (units < 0.1) return "<0.1";
  return units.toLocaleString("en-US", { maximumFractionDigits: units < 10 ? 1 : 0 });
}
