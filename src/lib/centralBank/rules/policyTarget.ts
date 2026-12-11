import { computeIorbMacroTighteningPp } from "@/lib/banking/rules/standingFacilities";
import { computeOvernightRepoMacroEffect } from "@/lib/centralBank/rules/overnightFacility";
import { computeReserveRequirementMacroEffect } from "@/lib/moneySupply/rules/reserveMultiplier";

/**
 * Chair-controlled inflation target and forward guidance stance.
 * Allows central banks to adopt tighter or looser inflation targets (within guardrails)
 * and publish formal guidance that anchors expectations proportional to bank credibility.
 */

export const INFLATION_TARGET_MIN = 0.5;
export const INFLATION_TARGET_MAX = 8.0;
export const INFLATION_TARGET_STEP = 0.25;
/** Cooldown between target revisions so chairs cannot reset scrutiny every turn. */
export const INFLATION_TARGET_COOLDOWN_TURNS = 24;

export type ForwardGuidanceStance = "hawkish" | "neutral" | "dovish";

/**
 * Resolve the effective inflation target for a central bank:
 * an explicit chair override wins over the era baseline when finite and within bounds.
 */
export function resolveEffectiveInflationTarget(
  eraBaselineTarget: number,
  override: number | null | undefined
): number {
  if (
    typeof override === "number" &&
    Number.isFinite(override) &&
    override >= INFLATION_TARGET_MIN &&
    override <= INFLATION_TARGET_MAX
  ) {
    return override;
  }
  return eraBaselineTarget;
}

export function validateInflationTarget(
  target: number | null
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (target === null) return { ok: true, value: null };
  if (!Number.isFinite(target) || target < INFLATION_TARGET_MIN || target > INFLATION_TARGET_MAX) {
    return {
      ok: false,
      error: `Inflation target must be between ${INFLATION_TARGET_MIN}% and ${INFLATION_TARGET_MAX}%.`,
    };
  }
  const snapped = Math.round(target / INFLATION_TARGET_STEP) * INFLATION_TARGET_STEP;
  if (Math.abs(snapped - target) > 1e-6) {
    return {
      ok: false,
      error: `Inflation target must move in ${INFLATION_TARGET_STEP}% increments.`,
    };
  }
  return { ok: true, value: snapped };
}

/**
 * Raising the inflation target above the era baseline erodes market credibility immediately
 * (moving the goalposts costs chair scrutiny); lowering or restoring target carries no penalty.
 */
export function targetChangeScrutinyPenalty(
  previousTarget: number,
  nextTarget: number,
  eraBaseline: number
): number {
  if (nextTarget <= previousTarget) return 0;
  const aboveBaseline = Math.max(0, nextTarget - Math.max(previousTarget, eraBaseline));
  if (aboveBaseline <= 0) return 0;
  return Math.min(20, Math.round(aboveBaseline * 5 * 10) / 10);
}

/**
 * Direct expectations-channel shift (pp) from formal forward guidance,
 * attenuated by central-bank credibility multiplier (0..1).
 */
export function forwardGuidanceInflationShiftPp(
  stance: ForwardGuidanceStance | null | undefined,
  credibilityMultiplier: number
): number {
  const mult = Number.isFinite(credibilityMultiplier)
    ? Math.max(0, Math.min(1, credibilityMultiplier))
    : 1;
  if (stance === "hawkish") return Math.round(-0.35 * mult * 100) / 100;
  if (stance === "dovish") return Math.round(0.35 * mult * 100) / 100;
  return 0;
}

/**
 * Single source of truth for combined discretionary policy pressure (pp):
 * combines any ministerial/PBoC policy directive with chair-set reserve
 * requirement stance, IORB floor rate, ON RRP sterilization, and forward guidance.
 * Returns `basePolicyStancePressure` unchanged when none of the chair toolkit
 * levers are set, preserving byte-identical legacy behavior.
 */
export function computeToolkitPolicyPressurePp(input: {
  basePolicyStancePressure?: number | null;
  bankReserveRequirement?: number | null;
  baselineReserveRequirement?: number;
  iorbRate?: number | null;
  overnightRepoBalance?: number | null;
  externalBroadMoney?: number | null;
  primeRate: number;
  forwardGuidance?: ForwardGuidanceStance | null;
  credibilityMultiplier: number;
}): number {
  const base =
    typeof input.basePolicyStancePressure === "number" &&
    Number.isFinite(input.basePolicyStancePressure)
      ? input.basePolicyStancePressure
      : 0;

  let extra = 0;
  if (
    typeof input.bankReserveRequirement === "number" &&
    Number.isFinite(input.bankReserveRequirement)
  ) {
    const baseline =
      typeof input.baselineReserveRequirement === "number" &&
      Number.isFinite(input.baselineReserveRequirement)
        ? input.baselineReserveRequirement
        : 0.1;
    extra += computeReserveRequirementMacroEffect(
      input.bankReserveRequirement,
      baseline
    ).inflationPressurePp;
  }

  if (typeof input.iorbRate === "number" && Number.isFinite(input.iorbRate) && input.iorbRate > 0) {
    extra += computeIorbMacroTighteningPp(input.iorbRate, input.primeRate);
  }

  if (
    typeof input.overnightRepoBalance === "number" &&
    Number.isFinite(input.overnightRepoBalance) &&
    input.overnightRepoBalance > 0
  ) {
    extra += computeOvernightRepoMacroEffect(
      input.overnightRepoBalance,
      input.externalBroadMoney
    ).inflationPressurePp;
  }

  if (input.forwardGuidance) {
    extra += forwardGuidanceInflationShiftPp(input.forwardGuidance, input.credibilityMultiplier);
  }

  return extra === 0 ? base : Math.round((base + extra) * 100) / 100;
}
