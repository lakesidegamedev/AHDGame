/**
 * National chain scale for multi-state retail chains (e.g. Aldi, Trader Joe's,
 * Best Buy). Opening physical stores across multiple states requires building
 * and paying fixed rent in every state, but standardized store playbooks and
 * national brand recognition trim fixed overhead and lift shopper familiarity.
 */

export interface ChainScaleEffect {
  /** Distinct states where this corporation runs a physical store. */
  stateCount: number;
  /** Multiplies fixed running inputs (1.00 at 1 state down to 0.85 at 7+ states). */
  fixedCostMultiplier: number;
  /** Multiplies store service appeal from national banner familiarity (1.00 up to 1.08). */
  brandServiceMultiplier: number;
}

export const CHAIN_FIXED_STEP = 0.025;
export const CHAIN_FIXED_MAX_DISCOUNT = 0.15;
export const CHAIN_BRAND_STEP = 0.015;
export const CHAIN_BRAND_MAX_BONUS = 0.08;

export function chainScaleEffect(distinctStoreStates: number): ChainScaleEffect {
  const stateCount = Math.max(
    1,
    Math.floor(Number.isFinite(distinctStoreStates) ? distinctStoreStates : 1)
  );
  const extra = stateCount - 1;
  return {
    stateCount,
    fixedCostMultiplier: 1 - Math.min(CHAIN_FIXED_MAX_DISCOUNT, extra * CHAIN_FIXED_STEP),
    brandServiceMultiplier: 1 + Math.min(CHAIN_BRAND_MAX_BONUS, extra * CHAIN_BRAND_STEP),
  };
}
