/**
 * Opt-in sliding-scale corporate labor rules (pure, zero IO).
 * Scales background-to-corporate worker availability and headcount intensity
 * with country `econScale` and bounded hot/cold labor market pressure.
 */
import { CAPACITY_REVENUE_PER_WORKER } from "@/lib/constants/capacityEconomyTables";

/** Opening corporate workforce share floor at very small modeled economy sizes. */
export const WORKER_ECON_FLOOR_SHARE = 0.05;

/** Typical ratio of corporate gross output to GDP value added across sectors. */
export const GROSS_REVENUE_TO_GDP_RATIO = 1.8;

/** Maximum +/- adjustment to sliding corporate worker pool from hot/cold market heat. */
export const SLIDING_LABOR_HEAT_MAX_ADJUSTMENT = 0.15;

/** Per-turn structural glide alpha for `referenceCorporateShare` at full ramp. */
export const SLIDING_LABOR_GLIDE_ALPHA = 0.14;

/** Minimum per-turn background transition rate when sliding labor scale is active. */
export const SLIDING_BACKGROUND_RELEASE_RATE = 0.12;

/** Max workforce share `econScale` may lead observed hiring when labor is tight. */
const SLIDING_MAX_HOT_ECON_LEAD = 0.03;

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0;
}

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Signed regional labor market heat in `[-1, 1]`:
 * positive when the labor market is running hot (low unemployment relative to
 * structural rate, positive output gap, tight hiring pool); negative when cold.
 */
export function laborMarketHeatScore(input: {
  unemploymentRate?: number | null;
  structuralRate?: number | null;
  outputGap?: number | null;
  priorTightness?: number | null;
}): number {
  const structural = clamp(finiteOr(input.structuralRate, 4.5), 1, 15);
  const unemployment = clamp(finiteOr(input.unemploymentRate, structural), 0, 100);
  const outputGap = clamp(finiteOr(input.outputGap, 0), -15, 15);
  const tightness =
    typeof input.priorTightness === "number" &&
    Number.isFinite(input.priorTightness) &&
    input.priorTightness >= 0
      ? input.priorTightness
      : null;

  const unemploymentSignal = (structural - unemployment) / 3;
  const outputGapSignal = outputGap / 8;
  const tightnessSignal = tightness !== null ? clamp((tightness - 0.85) * 1.5, -0.6, 1.2) : 0;

  return Math.tanh(0.55 * unemploymentSignal + 0.25 * outputGapSignal + 0.4 * tightnessSignal);
}

/**
 * Multiplier in `[1 - maxAdj, 1 + maxAdj]` adjusting the sliding corporate labor
 * pool target for hot (`> 1`) or cold (`< 1`) regional labor conditions.
 */
export function laborMarketHeatMultiplier(input: {
  unemploymentRate?: number | null;
  structuralRate?: number | null;
  outputGap?: number | null;
  priorTightness?: number | null;
}): number {
  const heat = laborMarketHeatScore(input);
  return 1 + SLIDING_LABOR_HEAT_MAX_ADJUSTMENT * heat;
}

export interface SlidingReferenceShareInput {
  prevReferenceShare: number;
  observedCorporateShare: number;
  econScale: number;
  structuralRate: number;
  unemploymentRate: number;
  outputGap?: number | null;
  priorTightness?: number | null;
  rebalanceShare: number;
}

/**
 * Advances `referenceCorporateShare` smoothly toward the econ-size and regional
 * corporate footprint target (+/-15% hot/cold heat) over the 24-turn ramp.
 *
 * Returns `prevReferenceShare` unchanged when `rebalanceShare <= 0`.
 */
export function slidingReferenceCorporateShare(input: SlidingReferenceShareInput): number {
  const prev = clamp(finiteOr(input.prevReferenceShare, 0), 0, 0.99);
  const s = clamp01(input.rebalanceShare);
  if (!(s > 0)) return prev;

  const structural = clamp(finiteOr(input.structuralRate, 4.5), 1, 15);
  const maxShare = Math.max(0, 0.99 - structural / 100);
  const econScale = clamp01(input.econScale);
  const observed = clamp(finiteOr(input.observedCorporateShare, 0), 0, 0.99);

  const heatInput = {
    unemploymentRate: input.unemploymentRate,
    structuralRate: structural,
    outputGap: input.outputGap,
    priorTightness: input.priorTightness,
  };
  const heat = laborMarketHeatScore(heatInput);
  const heatMult = laborMarketHeatMultiplier(heatInput);

  const econLead =
    heat > 0 ? Math.min(Math.max(0, econScale - observed), SLIDING_MAX_HOT_ECON_LEAD * heat) : 0;
  const baseAnchor = observed + econLead;
  const targetShare = clamp(baseAnchor * heatMult, 0, maxShare);
  const alpha = SLIDING_LABOR_GLIDE_ALPHA * s;
  return clamp(prev + alpha * (targetShare - prev), 0, maxShare);
}

export interface EconWorkerDemandScaleInput {
  /** Country's modeled corporate share of macro GDP in `[0, 1]`. */
  econScale: number;
  /** Country's half-year (one financial day) GDP in anchor units. */
  halfYearGdpAnchor: number;
  /** Country's total civilian labor force (workers). */
  countryLaborForce: number;
  /** Active 24-turn rebalance ramp share in `[0, 1]`. */
  rebalanceShare: number;
  /** Optional signed national labor heat in `[-1, 1]` (+/-5% fine adjustment). */
  laborHeat?: number | null;
}

/**
 * Multiplier in `(0, 1]` applied to legacy `calculateWorkers` headcounts so
 * corporate labor demand scales smoothly from the opening economy up to the real
 * civilian labor force at 100% of GDP (1.0 when rebalance is off or inputs are absent).
 */
export function econWorkerDemandScale(input: EconWorkerDemandScaleInput): number {
  const s = clamp01(input.rebalanceShare);
  if (!(s > 0)) return 1;
  const econScale = clamp01(input.econScale);
  if (
    !(econScale > 0) ||
    !Number.isFinite(input.halfYearGdpAnchor) ||
    !(input.halfYearGdpAnchor > 0) ||
    !Number.isFinite(input.countryLaborForce) ||
    !(input.countryLaborForce > 0)
  ) {
    return 1;
  }

  const fullGrossRevenuePerWorker =
    (input.halfYearGdpAnchor / input.countryLaborForce) * GROSS_REVENUE_TO_GDP_RATIO;
  if (!(fullGrossRevenuePerWorker > CAPACITY_REVENUE_PER_WORKER)) {
    return 1;
  }

  const targetWorkforceShare = WORKER_ECON_FLOOR_SHARE + (1 - WORKER_ECON_FLOOR_SHARE) * econScale;
  const targetRevenuePerWorker = Math.max(
    CAPACITY_REVENUE_PER_WORKER,
    (fullGrossRevenuePerWorker * econScale) / targetWorkforceShare
  );

  // Subtle +/-5% market-heat trim on desired labor intensity (hot markets run leaner).
  const heat = clamp(finiteOr(input.laborHeat, 0), -1, 1);
  const heatAdjustedRevenuePerWorker = targetRevenuePerWorker * (1 + 0.05 * heat);
  const targetScale = clamp(
    CAPACITY_REVENUE_PER_WORKER /
      Math.max(CAPACITY_REVENUE_PER_WORKER, heatAdjustedRevenuePerWorker),
    0.001,
    1
  );

  return 1 - s * (1 - targetScale);
}
