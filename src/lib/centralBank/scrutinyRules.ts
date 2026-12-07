/** Pure scrutiny constants and helpers shared by the chair turn and the wiki charts. */

/** Infamy (scrutiny) threshold above which chair bonuses are halved */
export const INFAMY_PENALTY_THRESHOLD = 25;

/**
 * Controls how much high scrutiny dampens positive effects (infamy reduction).
 * Multiplier = max(0.1, 1 - chairInfamy / POSITIVE_DAMPENING_SCALE)
 * At 0 infamy: 1.0x (full effect). At 75: 0.5x. At 150+: 0.1x floor.
 */
export const POSITIVE_DAMPENING_SCALE = 150;

/** Multiplier applied to scrutiny relief at the given scrutiny level. */
export function scrutinyReliefDampener(currentInfamy: number): number {
  return Math.max(0.1, 1 - currentInfamy / POSITIVE_DAMPENING_SCALE);
}

/** Scrutiny contribution uses percentage-point distance from the mandate. */
export const INFLATION_TARGET_BAND = 0.5;
const SCRUTINY_COEFFICIENT = 0.5;
const TARGET_GROWTH = 2;

/** Macro scrutiny change before gain cap, decay, and policy resolve relief. */
export function computeScrutinyDelta(
  inflationRate: number,
  gdpGrowth: number,
  currentInfamy: number,
  targetInflation = 2
): number {
  const gapBeyondBand = Math.abs(inflationRate - targetInflation) - INFLATION_TARGET_BAND;
  const inflationDelta =
    gapBeyondBand * (gapBeyondBand > 0 ? 2 * SCRUTINY_COEFFICIENT : SCRUTINY_COEFFICIENT);
  const growthDelta = (TARGET_GROWTH - gdpGrowth) * SCRUTINY_COEFFICIENT;
  const totalDelta = inflationDelta + growthDelta;
  return totalDelta < 0 ? totalDelta * scrutinyReliefDampener(currentInfamy) : totalDelta;
}
