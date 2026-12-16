/**
 * Pure national government approval drag from persistent high inflation or deflation.
 * Plain data in, ActiveModifier (or null inside the target comfort band) out.
 */
import type { ActiveModifier } from "@/lib/approval/activeModifier";

export const PRICE_STABILITY_APPROVAL_MODIFIER_ID = "macro_price_stability";

export interface PriceStabilityApprovalInput {
  inflationRate: number;
  targetInflation: number;
  offTargetInflationStreak?: number;
}

/**
 * Computes the ongoing national approval drag from price instability.
 * - Within `[0%, target + 1.0pp]`: 0 (no modifier).
 * - Above `target + 1.0pp`: -0.9 pts/pp, capped at -16 pts.
 * - Below `0%` (deflation): -1.5 pts/pp plus -0.25/turn persistence after 8 turns (up to -4), capped at -13 pts.
 */
export function computePriceStabilityApprovalModifier(
  input: PriceStabilityApprovalInput
): ActiveModifier | null {
  const inflation = input.inflationRate;
  const target = Number.isFinite(input.targetInflation) ? input.targetInflation : 2.0;
  if (!Number.isFinite(inflation)) return null;
  const streak =
    typeof input.offTargetInflationStreak === "number" &&
    Number.isFinite(input.offTargetInflationStreak)
      ? Math.trunc(input.offTargetInflationStreak)
      : 0;

  if (inflation > target + 1.0) {
    const excess = inflation - (target + 1.0);
    const effect = -Math.min(16, Math.round(excess * 0.9 * 10) / 10);
    if (effect === 0) return null;
    return {
      id: PRICE_STABILITY_APPROVAL_MODIFIER_ID,
      label: "Cost-of-living inflation",
      effect,
      source: "metric",
      detail: `Annual CPI at ${inflation.toFixed(1)}% is eroding household purchasing power above the ${target.toFixed(1)}% target.`,
    };
  }

  if (inflation < 0) {
    const depth = -inflation;
    const persistence = streak <= -8 ? Math.min(4, (-streak - 7) * 0.25) : 0;
    const effect = -Math.min(13, Math.round((depth * 1.5 + persistence) * 10) / 10);
    if (effect === 0) return null;
    return {
      id: PRICE_STABILITY_APPROVAL_MODIFIER_ID,
      label: "Deflationary squeeze",
      effect,
      source: "metric",
      detail: `Falling prices (${inflation.toFixed(1)}% CPI) are stalling household spending and raising real debt burdens.`,
    };
  }

  return null;
}
