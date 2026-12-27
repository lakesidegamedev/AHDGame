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

import { captureClientException } from "@/lib/observability/sentryClientLazy";
import {
  createStrategyRatesLookup as createLookup,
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
  const message = "Unknown persisted sector type: using inert strategy";
  // Avoid a static @sentry/nextjs import so client modules using sector
  // strategies never pull the full Sentry SDK into their initial chunk.
  if (typeof window !== "undefined") {
    captureClientException(new Error(message), {
      level: "error",
      extra: { sectorType },
    });
    return;
  }
  void import("@sentry/nextjs")
    .then((Sentry) => {
      Sentry.captureMessage(message, {
        level: "error",
        extra: { sectorType },
      });
    })
    .catch(() => {
      // Best-effort telemetry; never interrupt strategy lookups.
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

// Keep unknown-sector reporting on cache misses.
export const createStrategyRatesLookup = createLookup.bind(null, getEffectiveStrategyRates);
