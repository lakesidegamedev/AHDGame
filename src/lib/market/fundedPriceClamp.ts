/**
 * Funded market price pace and shock-responsive drift.
 *
 * The funded pace (`gameConfig.producerPriceMaxMove` for published prices,
 * `gameConfig.producerScarcityMaxMove` for scarcity memory, and
 * `producerPriceMaxMultiplier` for the ceiling) keeps ordinary market noise
 * sticky while letting genuine demand surges and supply shocks reprice faster
 * without overshooting persistent scarcity memory.
 *
 * PURE: plain numbers in, plain number out.
 */
import {
  FUNDED_SCARCITY_MAX,
  FUNDED_SCARCITY_MAX_MOVE,
  FUNDED_SCARCITY_MIN,
} from "./scarcityDrift";
import { softCeiling } from "./rules/softCeiling";

/** Calm-market per-turn drift share on funded global, reachable and state price legs. */
export const FUNDED_CALM_DRIFT_RATE = 0.1;
/** Shock per-turn drift share when target sits >= 30% away from previous price. */
export const FUNDED_SHOCK_DRIFT_RATE = 0.22;
/** Calm-market per-turn drift share on funded national prices (replaces flat 0.50 step). */
export const FUNDED_NATIONAL_CALM_DRIFT_RATE = 0.2;
/** Shock per-turn drift share on funded national prices. */
export const FUNDED_NATIONAL_SHOCK_DRIFT_RATE = 0.44;
const FUNDED_DRIFT_GAP_LOW = 0.05;
const FUNDED_DRIFT_GAP_HIGH = 0.3;

export interface FundedPricePace {
  /** Largest per-turn move of published prices (global, national, reachable, state). */
  maxMove?: number;
  /**
   * Optional separate per-turn cap for scarcity multiplier memory. Decoupling
   * this from `maxMove` lets spot prices react quickly to shocks without
   * permanently ratcheting scarcity memory. Falls back to `maxMove`.
   */
  scarcityMaxMove?: number;
  maxMultiplier?: number;
  /** Soft ceiling (issue #5448): approach the ceiling gradually instead of pinning on it. */
  softCeiling?: boolean;
}

/**
 * Shock-responsive drift rate for funded price legs.
 * Smoothly interpolates from `calmDrift` (relative gap <= 5%) up to
 * `shockDrift` (relative gap >= 30%) so ordinary S/D jitter stays calm while
 * acute surges and gluts close faster (still bounded by `clampFundedPrice`).
 */
export function fundedDriftRate(
  previous: number | null | undefined,
  target: number,
  calmDrift = FUNDED_CALM_DRIFT_RATE,
  shockDrift = FUNDED_SHOCK_DRIFT_RATE
): number {
  if (
    typeof previous !== "number" ||
    !Number.isFinite(previous) ||
    previous <= 0 ||
    !Number.isFinite(target) ||
    target <= 0
  ) {
    return calmDrift;
  }
  const relGap = Math.abs(target - previous) / previous;
  const weight = Math.max(
    0,
    Math.min(1, (relGap - FUNDED_DRIFT_GAP_LOW) / (FUNDED_DRIFT_GAP_HIGH - FUNDED_DRIFT_GAP_LOW))
  );
  return calmDrift + weight * (shockDrift - calmDrift);
}

/**
 * One shock-responsive partial-adjustment step on a funded price leg. Missing
 * or non-positive previous price takes the target directly (same as opening
 * turns on legacy drift).
 */
export function driftFundedPrice(
  previous: number | null | undefined,
  target: number,
  calmDrift = FUNDED_CALM_DRIFT_RATE,
  shockDrift = FUNDED_SHOCK_DRIFT_RATE
): number {
  if (typeof previous !== "number" || !Number.isFinite(previous) || previous <= 0) return target;
  if (!Number.isFinite(target)) return previous;
  const rate = fundedDriftRate(previous, target, calmDrift, shockDrift);
  return Math.round((previous + rate * (target - previous)) * 100) / 100;
}

/** The multiplier band's upper bound the clamp enforces, in the base's own unit. */
export function fundedPriceCeiling(nominalBase: number, pace: FundedPricePace = {}): number {
  const ceiling =
    typeof pace.maxMultiplier === "number" && pace.maxMultiplier >= 1
      ? pace.maxMultiplier
      : FUNDED_SCARCITY_MAX;
  return nominalBase * ceiling;
}

export function clampFundedPrice(
  next: number,
  previous: number | null | undefined,
  nominalBase: number,
  pace: FundedPricePace = {}
): number {
  if (!Number.isFinite(next)) return next;
  const maxMove =
    typeof pace.maxMove === "number" && pace.maxMove > 0 && pace.maxMove <= 1
      ? pace.maxMove
      : FUNDED_SCARCITY_MAX_MOVE;
  const ceiling =
    typeof pace.maxMultiplier === "number" && pace.maxMultiplier >= 1
      ? pace.maxMultiplier
      : FUNDED_SCARCITY_MAX;
  // Soften the target, not the paced price: softening after the pace bound
  // re-compressed an already softened price every turn, so a capped good with
  // unchanged demand slid toward the knee (about 3.0x to 2.1x base over 60
  // turns). Softened first, the price walks to the soft target and holds there.
  let target = next;
  if (pace.softCeiling && Number.isFinite(nominalBase) && nominalBase > 0)
    target = softCeiling(target, nominalBase * ceiling);
  let price = target;
  if (typeof previous === "number" && Number.isFinite(previous) && previous > 0)
    price = Math.min(previous * (1 + maxMove), Math.max(previous * (1 - maxMove), price));
  if (Number.isFinite(nominalBase) && nominalBase > 0)
    price = Math.min(
      fundedPriceCeiling(nominalBase, pace),
      Math.max(nominalBase * FUNDED_SCARCITY_MIN, price)
    );
  return Math.round(price * 100) / 100;
}
