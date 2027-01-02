/**
 * Pure rules linking statutory minimum wages, law-lever relief, and regional
 * living conditions to worker spending power and consumer-goods demand.
 *
 * - Includes the statutory minimum-wage floor in SpendingPowerPlant.wageMultiplier
 *   so minimum-wage raises lift household targets instead of being crowded out
 *   1-for-1 by spending-power top-ups.
 * - Derives a smooth, bounded working-household demand propensity multiplier
 *   ([0.95, 1.12]) from minimum-wage Kaitz ratio, workerDemandBoost levers,
 *   housing burden, healthcare coverage, and public safety.
 */
import {
  clampWageLevel,
  effectiveMinWageKaitz,
  minWageFloorMultiplier,
  MIN_WAGE_COMPRESSION_KAITZ_START,
} from "@/lib/labour/laborCost";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { resolveWorkerDemandBoost } from "@/lib/turn/corporation/lawLeverLookups";

export const WORKING_HOUSEHOLD_DEMAND_MIN = 0.95;
export const WORKING_HOUSEHOLD_DEMAND_MAX = 1.12;

const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

const finite = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * Effective plant wage multiplier for household spending-power targeting.
 * Combines the CEO wage slider, statutory federal/state minimum-wage floor,
 * and tech labor-cost multiplier so minimum-wage hikes lift spending targets
 * rather than being offset 1-for-1 by top-up reductions.
 */
export function spendingPowerPlantWageMultiplier(input: {
  wageLevel?: number | null;
  techLaborCostMultiplier: number;
  sectorType: string;
  countryKaitz?: number | null;
  stateKaitz?: number | null;
}): number {
  const baseWage = clampWageLevel(input.wageLevel ?? 1);
  const tech =
    Number.isFinite(input.techLaborCostMultiplier) && input.techLaborCostMultiplier > 0
      ? input.techLaborCostMultiplier
      : 1;
  const effectiveKaitz = effectiveMinWageKaitz(input.countryKaitz, input.stateKaitz);
  const floorMultiplier = minWageFloorMultiplier(input.sectorType, effectiveKaitz);
  return baseWage * floorMultiplier * tech;
}

/**
 * Resolve live regional healthcare coverage (%) from v2 reset observations ("16"),
 * v1 political board ("health.universalCare"), or legacy stateMetrics uninsured rate.
 */
export function resolveHealthcareCoveragePct(input: {
  resetCoverageRate?: number | null;
  politicalUniversalCare?: number | null;
  legacyUninsuredRatePct?: number | null;
}): number | undefined {
  const reset = finite(input.resetCoverageRate);
  if (reset !== null) return clamp(reset, 0, 100);
  const political = finite(input.politicalUniversalCare);
  if (political !== null) {
    // Political board scores sit on a 0-100 scale centered near 50; map smoothly
    // onto realistic coverage rates (~65% at score 0 up to 100% at score 100).
    return clamp(65 + political * 0.35, 0, 100);
  }
  const legacyUninsured = finite(input.legacyUninsuredRatePct);
  if (legacyUninsured !== null) return clamp(100 - legacyUninsured, 0, 100);
  return undefined;
}

/** Resolve live regional uninsured rate (%) from coverage sources; undefined if absent. */
export function resolveHealthcareUninsuredPct(input: {
  resetCoverageRate?: number | null;
  politicalUniversalCare?: number | null;
  legacyUninsuredRatePct?: number | null;
}): number | undefined {
  const coverage = resolveHealthcareCoveragePct(input);
  return coverage !== undefined ? clamp(100 - coverage, 0, 100) : undefined;
}

export interface WorkingHouseholdDemandInput {
  /** Binding state minimum-wage Kaitz ratio = max(federal, state). */
  effectiveKaitz?: number | null;
  /** Combined federal + state `workerDemandBoost` lever (L01 / L04). */
  workerDemandBoost?: number | null;
  /** Live v2 metric "24" (100-centered housing cost burden index; lower frees disposable cash). */
  housingCostBurdenIndex?: number | null;
  /** Live v1 political board "infrastructure.publicHousing" (0-100, 50 neutral, higher better). */
  housingAffordabilityScore?: number | null;
  /** Live healthcare coverage % (0-100, higher reduces precautionary medical hoarding). */
  healthcareCoveragePct?: number | null;
  /** Live v2 metric "31" (violent offenses per 100k, ~350 neutral, lower is safer). */
  violentCrimeRate?: number | null;
  /** Live v2 metric "32" (nonviolent offenses per 100k, ~2200 neutral, lower is safer). */
  nonviolentCrimeRate?: number | null;
  /** Live v1 political board "order.safety" (0-100, 50 neutral, higher is safer). */
  publicSafetyScore?: number | null;
}

/**
 * Smooth, bounded working-household consumer-goods demand propensity multiplier
 * in [0.95, 1.12]. Returns exactly 1.0 when all inputs are absent or neutral.
 */
export function workingHouseholdDemandMultiplier(input: WorkingHouseholdDemandInput): number {
  let delta = 0;

  // 1. Binding minimum wage MPC lift: low-wage workers spend a high share of raises on goods.
  const kaitz = finite(input.effectiveKaitz);
  if (kaitz !== null && kaitz > MIN_WAGE_COMPRESSION_KAITZ_START) {
    delta += Math.min(0.055, (kaitz - MIN_WAGE_COMPRESSION_KAITZ_START) * 0.11);
  }

  // 2. Direct federal + state workerDemandBoost levers (L01 / L04).
  const boost = finite(input.workerDemandBoost);
  if (boost !== null && boost !== 0) {
    delta += clamp(boost, -0.04, 0.06);
  }

  // 3. Housing burden: lower housing costs free disposable income; high burden squeezes it.
  const housingBurden = finite(input.housingCostBurdenIndex);
  if (housingBurden !== null) {
    delta += clamp(((100 - housingBurden) / 100) * 0.06, -0.035, 0.035);
  } else {
    const housingScore = finite(input.housingAffordabilityScore);
    if (housingScore !== null) {
      delta += clamp(((housingScore - 50) / 50) * 0.025, -0.025, 0.025);
    }
  }

  // 4. Healthcare coverage: stronger coverage lowers out-of-pocket medical drain.
  const coverage = finite(input.healthcareCoveragePct);
  if (coverage !== null) {
    delta += clamp(((coverage - 90) / 100) * 0.08, -0.025, 0.015);
  }

  // 5. Public safety: severe crime dampens local retail foot traffic and consumer spending.
  const violent = finite(input.violentCrimeRate);
  const nonviolent = finite(input.nonviolentCrimeRate);
  if (violent !== null || nonviolent !== null) {
    let safetyTerms = 0;
    let safetySum = 0;
    if (violent !== null) {
      safetySum += clamp((350 - violent) / 500, -1, 0.5);
      safetyTerms += 1;
    }
    if (nonviolent !== null) {
      safetySum += clamp((2200 - nonviolent) / 3000, -1, 0.5);
      safetyTerms += 1;
    }
    if (safetyTerms > 0) {
      delta += clamp((safetySum / safetyTerms) * 0.025, -0.025, 0.012);
    }
  } else {
    const safetyScore = finite(input.publicSafetyScore);
    if (safetyScore !== null) {
      delta += clamp(((safetyScore - 50) / 50) * 0.02, -0.02, 0.012);
    }
  }

  return (
    Math.round(
      clamp(1 + delta, WORKING_HOUSEHOLD_DEMAND_MIN, WORKING_HOUSEHOLD_DEMAND_MAX) * 10000
    ) / 10000
  );
}

export interface ResetMetricConsumerSignals {
  housingCostBurden?: number;
  coverageRate?: number;
  violentCrimeRate?: number;
  nonviolentCrimeRate?: number;
}

/**
 * Shared builder producing per-state working-household demand multipliers from
 * turn lookups so spending-power targeting and tiered household demand stay aligned.
 */
export function buildWorkingHouseholdDemandMultiplierByState(input: {
  states: ReadonlyArray<{ stateId: string; countryId: string }>;
  minWageRatioByCountry?: ReadonlyMap<string, number>;
  minWageRatioByState?: ReadonlyMap<string, number>;
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  lawLeversByState?: ReadonlyMap<string, Partial<LawLevers>>;
  resetSignalsByState?: ReadonlyMap<string, ResetMetricConsumerSignals>;
  politicalBoardByState?: ReadonlyMap<string, Readonly<Record<string, number>>>;
  legacyUninsuredByState?: ReadonlyMap<string, number | undefined>;
}): Map<string, number> {
  const out = new Map<string, number>();
  for (const { stateId, countryId } of input.states) {
    const countryLevers = input.lawLeversByCountry?.get(countryId);
    const stateLevers = input.lawLeversByState?.get(stateId);
    const effectiveKaitz = effectiveMinWageKaitz(
      input.minWageRatioByCountry !== undefined
        ? input.minWageRatioByCountry.get(countryId)
        : countryLevers?.wageFloor,
      input.minWageRatioByState !== undefined
        ? input.minWageRatioByState.get(stateId)
        : stateLevers?.wageFloor
    );
    const workerDemandBoost = resolveWorkerDemandBoost(countryLevers, stateLevers);
    const reset = input.resetSignalsByState?.get(stateId);
    const board = input.politicalBoardByState?.get(stateId);
    const coveragePct = resolveHealthcareCoveragePct({
      resetCoverageRate: reset?.coverageRate,
      politicalUniversalCare: board?.["health.universalCare"],
      legacyUninsuredRatePct: input.legacyUninsuredByState?.get(stateId),
    });
    const mult = workingHouseholdDemandMultiplier({
      effectiveKaitz,
      workerDemandBoost,
      housingCostBurdenIndex: reset?.housingCostBurden,
      housingAffordabilityScore: board?.["infrastructure.publicHousing"],
      healthcareCoveragePct: coveragePct,
      violentCrimeRate: reset?.violentCrimeRate,
      nonviolentCrimeRate: reset?.nonviolentCrimeRate,
      publicSafetyScore: board?.["order.safety"],
    });
    if (mult !== 1) out.set(stateId, mult);
  }
  return out;
}
