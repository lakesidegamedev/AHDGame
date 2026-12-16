/** FX policy previews share settlement quotes and expose conditional, not guaranteed, targets. */
import {
  DEFENCE_MAX_PRESSURE,
  quoteDefence,
  type DefenceMarket,
  type DefencePolicy,
} from "./defence";

export interface DefencePreviewContext extends DefenceMarket {
  buyReservesAnchor: number;
  sellReservesAnchor: number;
  macroTarget: number;
  driftAlpha: number;
  /** Legal policy range may be narrower than floating rate guardrails. */
  policyFloor?: number;
  policyCeiling?: number;
}

export function previewDefence(context: DefencePreviewContext, policy: DefencePolicy) {
  const direction = context.rawRate > policy.ceiling ? "buy" : "sell";
  const quote = quoteDefence(
    context,
    policy,
    direction === "buy" ? context.buyReservesAnchor : context.sellReservesAnchor
  );
  if (!quote) return null;
  // Constant fundamentals, no noise or organic flow, sustained maximum pressure.
  const a = Math.max(0.001, Math.min(1, context.driftAlpha));
  const p = DEFENCE_MAX_PRESSURE * context.adherence;
  const steady = (factor: number) => (context.macroTarget * a * factor) / (1 - (1 - a) * factor);
  const plausibleFloor = Math.max(context.hardFloor, steady(1 - p));
  const plausibleCeiling = Math.min(context.hardCeiling, steady(1 + p));
  return {
    ...quote,
    plausibleFloor,
    plausibleCeiling,
    fundamentalWarning: policy.ceiling < plausibleFloor || policy.floor > plausibleCeiling,
    reserveRunway:
      quote.spendAnchor > 0
        ? (direction === "buy" ? context.buyReservesAnchor : context.sellReservesAnchor) /
          quote.spendAnchor
        : null,
  };
}

export type InterventionBandPreset = "defend" | "steady" | "weaken" | "fundamentals";

function roundRate4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** True when macro fundamentals diverge enough from spot (>=1.5%) to merit a separate preset. */
export function fundamentalsDivergeFromSpot(context: DefencePreviewContext): boolean {
  if (!(context.rawRate > 0) || !(context.macroTarget > 0)) return false;
  return Math.abs(context.macroTarget - context.rawRate) / context.rawRate >= 0.015;
}

export function interventionBandPreset(
  context: DefencePreviewContext,
  preset: InterventionBandPreset
): { floor: number; ceiling: number } {
  const minBound = context.policyFloor ?? context.hardFloor;
  const maxBound = context.policyCeiling ?? context.hardCeiling;
  const anchor = preset === "fundamentals" ? context.macroTarget : context.rawRate;
  const middle = Math.max(minBound, Math.min(maxBound, anchor));

  // Lower exchange rate = stronger home currency.
  // "defend" sets a tight ceiling above spot to stop weakening.
  // "weaken" sets a tight floor below spot to cap appreciation / support exports.
  const [lowMult, highMult] =
    preset === "defend" ? [0.95, 1.005] : preset === "weaken" ? [0.995, 1.05] : [0.98, 1.02];

  const floor = roundRate4(Math.max(minBound, middle * lowMult));
  const ceiling = roundRate4(Math.min(maxBound, middle * highMult));
  if (floor < ceiling) return { floor, ceiling };

  // Clamped near a legal bound: preserve a valid non-empty band inside bounds.
  const step = 0.005;
  return {
    floor: roundRate4(Math.max(minBound, ceiling - step)),
    ceiling: roundRate4(Math.min(maxBound, floor + step)),
  };
}

export function stabilizationBand(
  context: DefencePreviewContext,
  around: "current" | "fundamentals"
) {
  return interventionBandPreset(context, around === "current" ? "steady" : "fundamentals");
}
