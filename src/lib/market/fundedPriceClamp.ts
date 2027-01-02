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
}

/** The multiplier band's upper bound the clamp enforces, in the base's own unit. */
export function fundedPriceCeiling(nominalBase: number, pace: FundedPricePace = {}): number {
  const ceiling =
    typeof pace.maxMultiplier === "number" &&
    Number.isFinite(pace.maxMultiplier) &&
    pace.maxMultiplier >= 1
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
  let price = next;
  if (typeof previous === "number" && Number.isFinite(previous) && previous > 0)
    price = Math.min(previous * (1 + maxMove), Math.max(previous * (1 - maxMove), price));
  if (Number.isFinite(nominalBase) && nominalBase > 0)
    price = Math.min(
      fundedPriceCeiling(nominalBase, pace),
      Math.max(nominalBase * FUNDED_SCARCITY_MIN, price)
    );
  return Math.round(price * 100) / 100;
}
