/**
 * Pure policy-cost pass-through and wage-cost headcount elasticity rules.
 * Portable: no DB, clock, randomness, or network access.
 */

const BASELINE_TARIFF_RATE_PCT = 5;
const TARIFF_COST_WEIGHT = 0.35;
const EXCISE_COST_WEIGHT = 0.2;
const CARBON_COST_WEIGHT = 0.15;
const MAX_POLICY_COST_FACTOR = 1.35;

const WAGE_ELASTICITY_NEUTRAL_MULTIPLIER = 1.15;
const WAGE_ELASTICITY_EXPONENT = -0.35;
const MIN_WAGE_ELASTICITY_MULTIPLIER = 0.65;

export interface PolicyCostBudgetSample {
  gdpAnchor: number;
  tariffRatePct?: number;
  exciseDutyRatePct?: number;
  carbonTaxRatePct?: number;
}

function nonNegativePct(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(200, value);
}

/**
 * Computes a GDP-weighted global landed policy cost factor (>= 1, capped at 1.35)
 * from enacted tariff, excise, and carbon tax rates. Normal tariffs (<= 5%) with
 * zero excise/carbon produce 1.0 (baseline-neutral); broad tariff walls or excises
 * lift producer cost pass-through smoothly.
 */
export function computePolicyCostPassThroughFactor(
  budgets: readonly PolicyCostBudgetSample[]
): number {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const b of budgets) {
    const weight = Number.isFinite(b.gdpAnchor) && b.gdpAnchor > 0 ? b.gdpAnchor : 0;
    if (weight <= 0) continue;
    const excessTariff = Math.max(0, nonNegativePct(b.tariffRatePct) - BASELINE_TARIFF_RATE_PCT);
    const excise = nonNegativePct(b.exciseDutyRatePct);
    const carbon = nonNegativePct(b.carbonTaxRatePct);
    const factor =
      1 +
      (excessTariff / 100) * TARIFF_COST_WEIGHT +
      (excise / 100) * EXCISE_COST_WEIGHT +
      (carbon / 100) * CARBON_COST_WEIGHT;
    weightedSum += weight * Math.min(MAX_POLICY_COST_FACTOR, factor);
    totalWeight += weight;
  }
  if (totalWeight <= 0) return 1;
  return Math.max(1, Math.min(MAX_POLICY_COST_FACTOR, weightedSum / totalWeight));
}

/**
 * Smooth headcount elasticity to elevated effective wage multipliers.
 * Neutral (1.0) up to 1.15x normal wages; above 1.15x firms substitute toward
 * leaner staffing (elasticity -0.35, floored at 0.65) without step cliffs.
 */
export function computeWageCostElasticityMultiplier(effectiveWageMultiplier: number): number {
  if (
    !Number.isFinite(effectiveWageMultiplier) ||
    effectiveWageMultiplier <= WAGE_ELASTICITY_NEUTRAL_MULTIPLIER
  ) {
    return 1;
  }
  return Math.max(
    MIN_WAGE_ELASTICITY_MULTIPLIER,
    Math.pow(effectiveWageMultiplier / WAGE_ELASTICITY_NEUTRAL_MULTIPLIER, WAGE_ELASTICITY_EXPONENT)
  );
}
