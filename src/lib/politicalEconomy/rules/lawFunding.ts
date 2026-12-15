/**
 * Pure authorization-vs-appropriation execution rules for statutory laws.
 * Separates legal mandate (law level) from operational delivery (appropriation funding).
 */

const STATUTORY_UNFUNDED_FLOOR = 0.15;
const MAX_OVERFUND_BONUS = 0.15;
const OVERFUND_DECAY_RATE = 2.0;

/**
 * Maps an appropriation funding ratio (e.g. 0 = shutdown/defunded, 1 = 100% funded,
 * 1.5 = 150% over-appropriated) to effective statutory law delivery multiplier.
 * - At 0% funding: retains a 15% statutory floor (law exists on paper, zero operational staff).
 * - From 0% to 100%: concave ramp (0.75 at 50%, 1.00 at 100%).
 * - Above 100%: diminishing bonus approaching +15% max (1.15).
 */
export function lawFundingEffectiveness(fundingRatio: number): number {
  if (!Number.isFinite(fundingRatio) || fundingRatio <= 0) {
    return STATUTORY_UNFUNDED_FLOOR;
  }
  if (fundingRatio <= 1) {
    return STATUTORY_UNFUNDED_FLOOR + (1 - STATUTORY_UNFUNDED_FLOOR) * Math.sqrt(fundingRatio);
  }
  return 1 + MAX_OVERFUND_BONUS * (1 - Math.exp(-OVERFUND_DECAY_RATE * (fundingRatio - 1)));
}

/**
 * Regional contribution weight for a law's scope:
 * - Exclusively regional laws (`allowedScope === "regional"`) have no national counterpart
 *   and carry full 1.0x weight on the regional board.
 * - Shared (`"both"`) laws supplement a national baseline at 0.5x weight.
 */
export function resolveRegionalScopeFactor(
  allowedScope: "national" | "regional" | "both",
  politicalEconomyV2Enabled: boolean
): number {
  if (!politicalEconomyV2Enabled) return 0.5;
  return allowedScope === "regional" ? 1.0 : 0.5;
}
