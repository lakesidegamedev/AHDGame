import type { CommodityType } from "@/lib/constants/commoditiesCore";
import { SECTOR_DEMAND, SECTOR_SUPPLY } from "@/lib/constants/commoditiesTables";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { applyExtractionIntensityRebalance } from "@/lib/extraction/rules/extractionRebalance";
import { eraForPreset } from "@/lib/seeds/presetSelector";

interface Strategy {
  strategyId?: string;
  transitionFromStrategyId?: string | null;
  transitionStartTurn?: number | null;
}

/** Recipes live for one ledger calculation. Two transitioning plants can
 * have different blends even when they share the same target strategy. */
export function createLedgerRecipes(
  currentTurn: number,
  preset: string | undefined,
  hardwareInputReliefStartTurn: number | undefined,
  extractionRebalanceShare: number
) {
  function build(st: OperatingSectorType, sector: Strategy) {
    // Use operating strategy rates when available, fall back to hardcoded maps
    const hasStrategy = sector.strategyId && sector.strategyId !== "standard";
    const strategyRates =
      hasStrategy || sector.transitionFromStrategyId
        ? getEffectiveStrategyRates(
            st,
            sector.strategyId ?? "standard",
            sector.transitionFromStrategyId,
            sector.transitionStartTurn,
            currentTurn,
            preset,
            hardwareInputReliefStartTurn
          )
        : null;

    // Planned economies produce state information, not sold airtime. Applied to
    // BOTH the strategy path and the legacy SECTOR_SUPPLY fallback, and mirrored
    // on the clearing offer in turn/corporation/index.ts — the ledger and the
    // offered book must stay in the same commodities.
    const rawSupplyMix: Partial<Record<CommodityType, number>> = strategyRates
      ? strategyRates.supply
      : Object.fromEntries((SECTOR_SUPPLY[st] ?? []).map((f) => [f.commodity, f.rate]));
    const supplyEntries = Object.entries(rawSupplyMix) as [CommodityType, number][];
    const demandRates =
      strategyRates ??
      (eraForPreset(preset ?? DEFAULT_SEED_PRESET) === "1991"
        ? getEffectiveStrategyRates(
            st,
            "standard",
            null,
            null,
            currentTurn,
            preset,
            hardwareInputReliefStartTurn
          )
        : null);
    const rawDemandRecord: Partial<Record<CommodityType, number>> = demandRates
      ? demandRates.demand
      : Object.fromEntries((SECTOR_DEMAND[st] ?? []).map((f) => [f.commodity, f.rate]));
    const effectiveDemandRecord =
      extractionRebalanceShare > 0
        ? applyExtractionIntensityRebalance(
            st,
            rawDemandRecord,
            extractionRebalanceShare,
            strategyRates?.supply
          )
        : rawDemandRecord;
    const demandEntries = Object.entries(effectiveDemandRecord) as [CommodityType, number][];

    return { supplyRates: rawSupplyMix, supplyEntries, demandEntries };
  }

  const cache = new Map<OperatingSectorType, Map<string, ReturnType<typeof build>>>();
  return (st: OperatingSectorType, sector: Strategy) => {
    if (sector.transitionFromStrategyId) return build(st, sector);
    const strategy = sector.strategyId ?? "standard";
    let recipes = cache.get(st);
    if (!recipes) {
      recipes = new Map();
      cache.set(st, recipes);
    }
    let recipe = recipes.get(strategy);
    if (!recipe) {
      recipe = build(st, sector);
      recipes.set(strategy, recipe);
    }
    return recipe;
  };
}
