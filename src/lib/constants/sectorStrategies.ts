/**
 * Sector strategies a corporation can pick, and what switching costs. Each sector
 * type has 4 to 8 strategies in SECTOR_STRATEGIES that change which commodities it
 * consumes and produces; margin follows the commodity market, not the strategy.
 * Switching charges 25% of daily revenue, phases in over 12 turns with a -5 point
 * margin penalty, and locks further changes for 24 turns (getEffectiveStrategyRates).
 *
 * The tables live in sectorStrategiesTables and the formulas in
 * corporations/rules/sectorStrategies. This module forwards both and keeps the
 * telemetry for unknown persisted sector types, which the rules zone cannot hold.
 */

import * as Sentry from "@sentry/nextjs";
import {
  getEffectiveStrategyRates as getEffectiveStrategyRatesRule,
  getStrategy as getStrategyRule,
} from "@/lib/corporations/rules/sectorStrategies";
import {
  SECTOR_STRATEGIES,
  type EffectiveStrategyRates,
  type SectorStrategy,
  type StrategyOptions,
} from "./sectorStrategiesTables";

export * from "./sectorStrategiesTables";
export {
  getMediaOperatingModelStrategies,
  getSectorStrategies,
  plannedEconomyMediaSupplyFactor,
} from "@/lib/corporations/rules/sectorStrategies";

const reportedUnknownSectorTypes = new Set<string>();

function reportUnknownSectorType(sectorType: string): void {
  if (Object.hasOwn(SECTOR_STRATEGIES, sectorType)) return;
  if (reportedUnknownSectorTypes.has(sectorType)) return;
  reportedUnknownSectorTypes.add(sectorType);
  Sentry.captureMessage("Unknown persisted sector type: using inert strategy", {
    level: "error",
    extra: { sectorType },
  });
}

export function getStrategy(
  sectorType: string,
  strategyId: string,
  preset?: string,
  options?: StrategyOptions
): SectorStrategy {
  reportUnknownSectorType(sectorType);
  return getStrategyRule(sectorType, strategyId, preset, options);
}

export function getEffectiveStrategyRates(
  sectorType: string,
  strategyId: string,
  transitionFromStrategyId: string | undefined | null,
  transitionStartTurn: number | undefined | null,
  currentTurn: number,
  preset?: string,
  hardwareInputReliefStartTurn?: number | null,
  options?: StrategyOptions
): EffectiveStrategyRates {
  reportUnknownSectorType(sectorType);
  return getEffectiveStrategyRatesRule(
    sectorType,
    strategyId,
    transitionFromStrategyId,
    transitionStartTurn,
    currentTurn,
    preset,
    hardwareInputReliefStartTurn,
    options
  );
}

/**
 * Share read-only rates within a pass. The turn, preset and hardware relief
 * window are fixed for the lifetime of this lookup. Switching plants can
 * have different starting recipes and dates even with the same target.
 */
export function createStrategyRatesLookup(
  turn: number,
  preset?: string,
  hardwareInputReliefStartTurn?: number | null
) {
  const ratesByType = new Map<string, Map<string, EffectiveStrategyRates>>();
  return (sector: {
    sectorType: string;
    strategyId?: string | null;
    transitionFromStrategyId?: string | null;
    transitionStartTurn?: number | null;
  }) => {
    const id = sector.strategyId ?? "standard";
    let byStrategy: Map<string, EffectiveStrategyRates> | undefined;
    if (sector.transitionFromStrategyId == null) {
      byStrategy = ratesByType.get(sector.sectorType);
      if (!byStrategy) ratesByType.set(sector.sectorType, (byStrategy = new Map()));
      const cached = byStrategy.get(id);
      if (cached) return cached;
    }
    const rates = getEffectiveStrategyRates(
      sector.sectorType,
      id,
      sector.transitionFromStrategyId,
      sector.transitionStartTurn,
      turn,
      preset,
      hardwareInputReliefStartTurn
    );
    byStrategy?.set(id, rates);
    return rates;
  };
}
