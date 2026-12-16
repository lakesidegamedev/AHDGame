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

export interface ScrutinyDeltaOptions {
  /** Signed consecutive turns outside price stability (+ high, - deflation). */
  offTargetInflationStreak?: number;
  /** True when the Chair's rate stance matches the policy target corridor. */
  stanceIsCorrect?: boolean;
  /** Enables persistence scrutiny escalation when passive during entrenched misses. */
  consumerExpectationsEnabled?: boolean;
}

/** Macro scrutiny change before gain cap, decay, and policy resolve relief. */
export function computeScrutinyDelta(
  inflationRate: number,
  gdpGrowth: number,
  currentInfamy: number,
  targetInflation = 2,
  options?: ScrutinyDeltaOptions
): number {
  const inflationMiss = Math.abs(inflationRate - targetInflation);
  const gapBeyondBand = inflationMiss - INFLATION_TARGET_BAND;
  let inflationDelta =
    gapBeyondBand * (gapBeyondBand > 0 ? 2 * SCRUTINY_COEFFICIENT : SCRUTINY_COEFFICIENT);
  const streak = Math.abs(options?.offTargetInflationStreak ?? 0);
  if (
    options?.consumerExpectationsEnabled === true &&
    streak >= 8 &&
    options.stanceIsCorrect === false &&
    inflationDelta > 0
  ) {
    inflationDelta *= 1.5;
  }
  let growthDelta = (TARGET_GROWTH - gdpGrowth) * SCRUTINY_COEFFICIENT;
  // Strong GDP growth cannot erase price-mandate scrutiny when inflation breaches target +/- 1.5pp.
  if (
    options?.consumerExpectationsEnabled === true &&
    inflationMiss > 1.5 &&
    growthDelta < 0 &&
    inflationDelta > 0
  ) {
    growthDelta = Math.max(growthDelta, -0.25 * inflationDelta);
  }
  const totalDelta = inflationDelta + growthDelta;
  return totalDelta < 0 ? totalDelta * scrutinyReliefDampener(currentInfamy) : totalDelta;
}
