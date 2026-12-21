/**
 * Shock-responsive drift formulas for funded commodity pricing.
 *
 * Keeps ordinary market noise sticky (`calmDrift` for gaps <= 5%) while
 * ramping smoothly up to `shockDrift` for gaps >= 30% so genuine surges and
 * gluts reprice faster without whipsawing calm markets.
 *
 * PURE: plain numbers in, plain number out.
 */

/** Calm-market per-turn drift share on funded global, reachable and state price legs. */
export const FUNDED_CALM_DRIFT_RATE = 0.11;
/** Shock per-turn drift share when target sits >= 30% away from previous price. */
export const FUNDED_SHOCK_DRIFT_RATE = 0.24;
/** Calm-market per-turn drift share on funded national prices (replaces flat 0.50 step). */
export const FUNDED_NATIONAL_CALM_DRIFT_RATE = 0.22;
/** Shock per-turn drift share on funded national prices. */
export const FUNDED_NATIONAL_SHOCK_DRIFT_RATE = 0.44;
const FUNDED_DRIFT_GAP_LOW = 0.05;
const FUNDED_DRIFT_GAP_HIGH = 0.3;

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
