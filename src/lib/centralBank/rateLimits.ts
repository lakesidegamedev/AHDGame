/**
 * Per-move rate limits for the rate-setting UI, built on the same helpers the
 * rate API and the committee executor use (`maxHikeDeltaFor`, `maxCutDeltaFor`).
 * Pure: no database, clock or React.
 */
import {
  MAX_RATE_CHANGE_DELTA,
  MAX_RATE_CUT_DELTA,
  PRIME_RATE_CEILING,
  PRIME_RATE_STEP,
  RATE_CHANGE_COOLDOWN_TURNS,
  maxCutDeltaFor,
  maxHikeDeltaFor,
  rateChangeCooldownFor,
  snapToPrimeRateGrid,
} from "@/lib/db/types/centralBank";
import { resolveEffectiveInflationSignal } from "@/lib/nppAutonomy/rules/chairToolkit";

export interface RateLimits {
  /** Highest hike (pp) allowed in one move this turn. */
  maxHike: number;
  /** Deepest cut (pp, positive number) allowed in one move. */
  maxCut: number;
  /** Turns required between rate changes under current inflation conditions. */
  cooldownTurns: number;
  /** Lowest and highest rate reachable in one move from the current rate. */
  floor: number;
  ceiling: number;
  /** True when inflation is far enough over target to widen the hike cap. */
  widened: boolean;
  /** True when deflation or severely restrictive rates widen the cut cap. */
  cutWidened: boolean;
  /** True when cutting beyond 0.75 pp incurs aggressive-cut scrutiny (waived under widened cuts). */
  aggressiveCutScrutinyApplies: boolean;
  /** Present when `widened` or `cutWidened`: actual CPI (%) behind the cap, for the explainer. */
  inflation: number | null;
  /** Present when widened and consumer expectations differ from actual CPI. */
  expectedInflation?: number | null;
  target: number | null;
  /** Quick-pick hike sizes (pp) up to the cap, on the quarter-point grid. */
  hikeSteps: number[];
  /** Quick-pick cut sizes (pp, positive numbers) up to the cap, on the quarter-point grid. */
  cutSteps: number[];
}

const CRISIS_MOVE_PRESETS = [0.75, 1.5, 3, 6, 9, 12] as const;

function buildQuickSteps(maxMove: number, room: number): number[] {
  const steps: number[] = [];
  if (room <= 0) return steps;
  if (maxMove <= 3) {
    for (let step = MAX_RATE_CHANGE_DELTA; step <= room + 1e-9; step += MAX_RATE_CHANGE_DELTA) {
      steps.push(Math.round(step / PRIME_RATE_STEP) * PRIME_RATE_STEP);
    }
  } else {
    for (const preset of CRISIS_MOVE_PRESETS) {
      if (preset <= room + 1e-9) steps.push(preset);
    }
  }
  const top = Math.floor((room + 1e-9) / PRIME_RATE_STEP) * PRIME_RATE_STEP;
  if (top > 0 && !steps.includes(top)) steps.push(top);
  return steps;
}

export function computeRateLimits(params: {
  primeRate: number;
  inflation?: number | null;
  expectedInflation?: number | null;
  target?: number | null;
  neutralRate?: number | null;
}): RateLimits {
  const { inflation, expectedInflation, target, neutralRate } = params;
  const effectiveInflation =
    typeof inflation === "number" && typeof target === "number"
      ? resolveEffectiveInflationSignal(inflation, target, expectedInflation ?? undefined)
      : null;
  const gap =
    effectiveInflation !== null && typeof target === "number" ? effectiveInflation - target : null;
  // The server measures every limit from the grid-snapped stored rate.
  const base = snapToPrimeRateGrid(params.primeRate);
  const maxHike = maxHikeDeltaFor(gap);
  const maxCut = maxCutDeltaFor(gap, base, neutralRate);
  const cooldownTurns = rateChangeCooldownFor(gap, base, neutralRate);
  const widened = maxHike > MAX_RATE_CHANGE_DELTA;
  const cutWidened = maxCut > MAX_RATE_CUT_DELTA;
  const floor = Math.max(0, base - maxCut);
  const ceiling = Math.min(PRIME_RATE_CEILING, base + maxHike);
  const hikeSteps = widened ? buildQuickSteps(maxHike, ceiling - base) : [];
  const cutSteps = cutWidened ? buildQuickSteps(maxCut, base - floor) : [];
  const anyWidened = widened || cutWidened;
  const hasDistinctExpected =
    typeof expectedInflation === "number" &&
    Number.isFinite(expectedInflation) &&
    typeof inflation === "number" &&
    Math.abs(expectedInflation - inflation) >= 0.05;
  return {
    maxHike,
    maxCut,
    cooldownTurns,
    floor,
    ceiling,
    widened,
    cutWidened,
    aggressiveCutScrutinyApplies: !cutWidened,
    inflation: anyWidened ? (inflation ?? null) : null,
    expectedInflation: anyWidened && hasDistinctExpected ? expectedInflation : null,
    target: anyWidened ? (target ?? null) : null,
    hikeSteps,
    cutSteps,
  };
}

/** One plain sentence for why the hike or cut cap is wider than usual; null when ordinary. */
export function widenedCapSentence(limits: RateLimits): string | null {
  if (
    (!limits.widened && !limits.cutWidened) ||
    limits.inflation === null ||
    limits.target === null
  ) {
    return null;
  }
  const cooldownNote =
    limits.cooldownTurns < RATE_CHANGE_COOLDOWN_TURNS
      ? ` Cooldown is shortened to ${limits.cooldownTurns} turns.`
      : "";
  const expectedNote =
    limits.expectedInflation != null ? ` (expected ${limits.expectedInflation.toFixed(1)}%)` : "";
  if (limits.widened && !limits.cutWidened) {
    return `Inflation is ${limits.inflation.toFixed(1)}%${expectedNote} against a ${limits.target.toFixed(1)}% target, so this turn you may raise the rate by up to ${limits.maxHike.toFixed(2)} points in one move instead of ${MAX_RATE_CHANGE_DELTA.toFixed(2)}.${cooldownNote}`;
  }
  if (limits.cutWidened && !limits.widened) {
    return `Inflation is ${limits.inflation.toFixed(1)}%${expectedNote} against a ${limits.target.toFixed(1)}% target, so this turn you may cut the rate by up to ${limits.maxCut.toFixed(2)} points in one move instead of ${MAX_RATE_CUT_DELTA.toFixed(2)} with no aggressive-cut scrutiny.${cooldownNote}`;
  }
  return `Inflation is ${limits.inflation.toFixed(1)}%${expectedNote} against a ${limits.target.toFixed(1)}% target, so this turn you may raise the rate by up to ${limits.maxHike.toFixed(2)} points or cut by up to ${limits.maxCut.toFixed(2)} points in one move.${cooldownNote}`;
}
