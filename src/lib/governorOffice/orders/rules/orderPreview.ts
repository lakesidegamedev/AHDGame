/**
 * Pure presentation and rate-step rules for Executive Orders / Orders in Council.
 *
 * Keeps ideological lean classification, description resolution, and bounded
 * temporary tax-order stepping pure and shared across the modal and server
 * issuance / reversion paths.
 */

import { taxSliderNpcEconomic } from "@/lib/resetLegislation/rules/taxPosition";

const LEAN_THRESHOLD = 0.25;
const GRID_EPS = 1e-9;

export type OrderLeanDirection = "left" | "right" | "centrist";

export interface OrderIdeologicalLean {
  lean: OrderLeanDirection;
  label: "Left-leaning" | "Right-leaning" | "Centrist";
  shortLabel: "Left" | "Right" | "Center";
  economic: number | null;
  social: number | null;
}

export interface PolicyPositionLike {
  economic?: number | null;
  social?: number | null;
}

export interface TaxSliderStepSpec {
  minRate: number;
  maxRate: number;
  step: number;
  taxType?: string;
}

export interface TaxOrderTargetResult {
  beforeRate: number;
  afterRate: number;
  stepSize: number;
  clamped: boolean;
  noOp: boolean;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function leanFromScore(score: number): Pick<OrderIdeologicalLean, "lean" | "label" | "shortLabel"> {
  if (score <= -LEAN_THRESHOLD) {
    return { lean: "left", label: "Left-leaning", shortLabel: "Left" };
  }
  if (score >= LEAN_THRESHOLD) {
    return { lean: "right", label: "Right-leaning", shortLabel: "Right" };
  }
  return { lean: "centrist", label: "Centrist", shortLabel: "Center" };
}

/**
 * Classify whether shifting from `current` to `proposed` leans left, right, or
 * centrist. Uses the directional shift in economic + social space first so the
 * player sees which political direction the order pushes policy; falls back to
 * the proposed option's absolute position when the delta is neutral.
 */
export function classifyPolicyShiftLean(
  current: PolicyPositionLike | undefined,
  proposed: PolicyPositionLike | undefined
): OrderIdeologicalLean {
  const curEcon = finiteOrNull(current?.economic) ?? 0;
  const curSoc = finiteOrNull(current?.social) ?? 0;
  const propEcon = finiteOrNull(proposed?.economic);
  const propSoc = finiteOrNull(proposed?.social);

  const deltaScore = (propEcon ?? 0) - curEcon + ((propSoc ?? 0) - curSoc);
  const fallbackScore = (propEcon ?? 0) + (propSoc ?? 0);
  const effectiveScore = Math.abs(deltaScore) >= LEAN_THRESHOLD ? deltaScore : fallbackScore;

  return {
    ...leanFromScore(effectiveScore),
    economic: propEcon,
    social: propSoc,
  };
}

/**
 * Classify the ideological lean of a temporary tax-rate executive order using
 * the same delta-force rule NPC legislators vote on (`taxSliderNpcEconomic`).
 */
export function classifyTaxOrderLean(
  taxSlider: { minRate: number; maxRate: number; taxType?: string },
  currentRate: number,
  proposedRate: number
): OrderIdeologicalLean {
  const economic = taxSliderNpcEconomic(taxSlider, currentRate, proposedRate);
  return {
    ...leanFromScore(economic),
    economic,
    social: null,
  };
}

/**
 * One bounded executive-order step on a tax slider: a tenth of the legal range,
 * snapped to the slider's step grid (minimum one grid step).
 */
export function taxOrderStepSize(
  taxSlider: Pick<TaxSliderStepSpec, "minRate" | "maxRate" | "step">
): number {
  const range = taxSlider.maxRate - taxSlider.minRate;
  if (!(range > 0) || !(taxSlider.step > 0)) return 0;
  const gridSteps = Math.max(1, Math.round(range / 10 / taxSlider.step));
  return Number((gridSteps * taxSlider.step).toFixed(6));
}

function snapToSliderGrid(
  taxSlider: Pick<TaxSliderStepSpec, "minRate" | "maxRate" | "step">,
  rawRate: number
): number {
  const clamped = Math.min(taxSlider.maxRate, Math.max(taxSlider.minRate, rawRate));
  const k = Math.round((clamped - taxSlider.minRate) / taxSlider.step);
  return Number((taxSlider.minRate + k * taxSlider.step).toFixed(6));
}

/**
 * Compute the bounded target rate for a 1-step or 2-step executive order on a
 * tax-slider law. Mirrors policy-ladder clamping: a 2-step shift that lands on
 * the same boundary as a 1-step shift reports `clamped: true` so the caller
 * asks for 1 step instead of charging 2 AP for a 1-step move.
 */
export function computeTaxOrderTargetRate(
  taxSlider: Pick<TaxSliderStepSpec, "minRate" | "maxRate" | "step">,
  currentRate: number,
  direction: 1 | -1,
  steps: 1 | 2
): TaxOrderTargetResult {
  const stepSize = taxOrderStepSize(taxSlider);
  if (!(stepSize > 0)) {
    return {
      beforeRate: currentRate,
      afterRate: currentRate,
      stepSize: 0,
      clamped: false,
      noOp: true,
    };
  }
  const oneStepRate = snapToSliderGrid(taxSlider, currentRate + direction * stepSize);
  const afterRate =
    steps === 1 ? oneStepRate : snapToSliderGrid(taxSlider, currentRate + direction * stepSize * 2);
  const noOp = Math.abs(afterRate - currentRate) < taxSlider.step - GRID_EPS;
  const clamped =
    !noOp && steps === 2 && Math.abs(afterRate - oneStepRate) < taxSlider.step - GRID_EPS;
  return {
    beforeRate: currentRate,
    afterRate,
    stepSize,
    clamped,
    noOp,
  };
}

/** Extract numeric rate from a synthetic `"rate:<value>"` policyOptionId without regex. */
export function parseRateFromPolicyOptionId(policyOptionId: string | undefined): number | null {
  if (!policyOptionId || !policyOptionId.startsWith("rate:")) return null;
  const raw = policyOptionId.slice(5).trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Resolve non-empty policy and option descriptions without duplicating identical text. */
export function resolveOrderDescription(
  type: { description?: string; explanation?: string } | undefined,
  proposedOption?: { explanation?: string } | undefined
): { policyDescription: string | null; optionDescription: string | null } {
  const policyRaw = (type?.description || type?.explanation || "").trim();
  const optionRaw = (proposedOption?.explanation || "").trim();
  const policyDescription = policyRaw.length > 0 ? policyRaw : null;
  const optionDescription =
    optionRaw.length > 0 && optionRaw !== policyDescription ? optionRaw : null;
  return { policyDescription, optionDescription };
}

/** Format a tax rate percentage cleanly (e.g. `7%` or `7.5%`). */
export function formatOrderTaxRate(rate: number): string {
  const rounded = Number(rate.toFixed(2));
  return `${rounded}%`;
}
