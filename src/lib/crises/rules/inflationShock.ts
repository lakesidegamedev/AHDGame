/**
 * Pure bounds for direct crisis inflation shocks applied outside `inflationRecalc`.
 * Keeps authored/emergent crisis hits meaningful without causing multi-point single-turn jumps.
 */

const CRISIS_TURN_INFLATION_DELTA_CAP = 0.5;
const CRISIS_INTERACTION_INFLATION_DELTA_CAP = 0.75;

function clampDelta(rawDelta: number, cap: number): number {
  if (!Number.isFinite(rawDelta) || rawDelta === 0) return 0;
  const clamped = Math.max(-cap, Math.min(cap, rawDelta));
  return Math.round(clamped * 10_000) / 10_000;
}

/** Bounds net per-turn direct crisis inflation deltas per country. */
export function clampCrisisTurnInflationDelta(rawDelta: number): number {
  return clampDelta(rawDelta, CRISIS_TURN_INFLATION_DELTA_CAP);
}

/** Bounds one-shot crisis decision or routed intent inflation deltas. */
export function clampCrisisInteractionInflationDelta(rawDelta: number): number {
  return clampDelta(rawDelta, CRISIS_INTERACTION_INFLATION_DELTA_CAP);
}
