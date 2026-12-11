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
  /** Deepest cut (pp, positive number) allowed in one move this turn. */
  maxCut: number;
  /** Turns required between rate changes under current inflation conditions. */
  cooldownTurns: number;
  /** Lowest and highest rate reachable in one move from the current rate. */
  floor: number;
  ceiling: number;
  /** True when either the hike cap or the cut cap is widened beyond ordinary limits. */
  widened: boolean;
  /** True when inflation is far enough over target to widen the hike cap. */
  hikeWidened: boolean;
  /** True when deflation or a restrictive crisis rate widens the cut cap (and waives cut scrutiny). */
  cutWidened: boolean;
  /** Present when `widened`: actual CPI (%) behind the widened cap, for the explainer. */
  inflation: number | null;
  /** Present when `widened` and consumer expectations differ from actual CPI. */
  expectedInflation?: number | null;
  target: number | null;
  /** Quick-pick hike sizes (pp) up to the cap, on the quarter-point grid. */
  hikeSteps: number[];
  /** Quick-pick cut sizes (pp, positive numbers) up to the cap, on the quarter-point grid. */
  cutSteps: number[];
}

const CRISIS_STEP_PRESETS = [0.75, 1.5, 3, 6, 9, 12] as const;

function buildQuickSteps(maxDelta: number, room: number): number[] {
  if (room <= 1e-9) return [];
  const steps: number[] = [];
  if (maxDelta <= 3) {
    for (let step = MAX_RATE_CHANGE_DELTA; step <= room + 1e-9; step += MAX_RATE_CHANGE_DELTA) {
      steps.push(Math.round(step / PRIME_RATE_STEP) * PRIME_RATE_STEP);
    }
  } else {
    for (const preset of CRISIS_STEP_PRESETS) {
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
  const actualGap =
    typeof inflation === "number" &&
    Number.isFinite(inflation) &&
    typeof target === "number" &&
    Number.isFinite(target)
      ? inflation - target
      : null;
  // The server measures every limit from the grid-snapped stored rate.
  const base = snapToPrimeRateGrid(params.primeRate);
  const maxHike = maxHikeDeltaFor(gap);
  const maxCut = maxCutDeltaFor(gap, {
    actualInflationGap: actualGap,
    primeRate: base,
    neutralRate,
  });
  const cooldownTurns = rateChangeCooldownFor(gap, actualGap);
  const hikeWidened = maxHike > MAX_RATE_CHANGE_DELTA;
  const cutWidened = maxCut > MAX_RATE_CUT_DELTA;
  const widened = hikeWidened || cutWidened;
  const floor = Math.max(0, base - maxCut);
  const ceiling = Math.min(PRIME_RATE_CEILING, base + maxHike);
  const hikeSteps = hikeWidened ? buildQuickSteps(maxHike, ceiling - base) : [];
  const cutSteps = cutWidened ? buildQuickSteps(maxCut, base - floor) : [];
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
    hikeWidened,
    cutWidened,
    inflation: widened ? (inflation ?? null) : null,
    expectedInflation: widened && hasDistinctExpected ? expectedInflation : null,
    target: widened ? (target ?? null) : null,
    hikeSteps,
    cutSteps,
  };
}

/** One plain sentence for why the hike or cut cap is wider than usual; null when it is not. */
export function widenedCapSentence(limits: RateLimits): string | null {
  if (!limits.widened || limits.inflation === null || limits.target === null) return null;
  const cooldownNote =
    limits.cooldownTurns < RATE_CHANGE_COOLDOWN_TURNS
      ? ` Cooldown is shortened to ${limits.cooldownTurns} turns.`
      : "";
  const expectedNote =
    limits.expectedInflation != null ? ` (expected ${limits.expectedInflation.toFixed(1)}%)` : "";
  if (limits.hikeWidened && limits.cutWidened) {
    return `Inflation is ${limits.inflation.toFixed(1)}%${expectedNote} against a ${limits.target.toFixed(1)}% target, so this turn you may raise the rate by up to ${limits.maxHike.toFixed(2)} points or cut by up to ${limits.maxCut.toFixed(2)} points without extra scrutiny.${cooldownNote}`;
  }
  if (limits.cutWidened) {
    return `Inflation is ${limits.inflation.toFixed(1)}%${expectedNote} against a ${limits.target.toFixed(1)}% target, so this turn you may cut the rate by up to ${limits.maxCut.toFixed(2)} points in one move instead of ${MAX_RATE_CUT_DELTA.toFixed(2)} without extra scrutiny.${cooldownNote}`;
  }
  return `Inflation is ${limits.inflation.toFixed(1)}%${expectedNote} against a ${limits.target.toFixed(1)}% target, so this turn you may raise the rate by up to ${limits.maxHike.toFixed(2)} points in one move instead of ${MAX_RATE_CHANGE_DELTA.toFixed(2)}.${cooldownNote}`;
}
