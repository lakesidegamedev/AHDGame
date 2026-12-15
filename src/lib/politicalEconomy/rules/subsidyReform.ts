/**
 * Pure industrial subsidy fiscal ceiling and utilization-conditioned relief rules.
 * Prevents pro-cyclical revenue-linked subsidy outlays from ballooning into double-digit GDP deficits.
 */

const DEFAULT_SUBSIDY_MAX_GDP_SHARE = 0.04;

export interface SubsidyBudgetCapInput {
  rawAnnualCost: number;
  jurisdictionGdp: number;
  maxGdpShare?: number;
}

export interface SubsidyBudgetCapResult {
  cappedAnnualCost: number;
  capAmount: number;
  /** Pro-rata fill ratio in [0, 1] applied back to subsidized firms when the cap binds. */
  budgetFillRatio: number;
  capBound: boolean;
}

/**
 * Caps total annual subsidy outlays for a federal or state jurisdiction against GDP.
 * Returns the exact pro-rata `budgetFillRatio` so corporate benefit and fiscal cost stay reconciled.
 */
export function capSubsidyCostToGdp(input: SubsidyBudgetCapInput): SubsidyBudgetCapResult {
  const raw =
    Number.isFinite(input.rawAnnualCost) && input.rawAnnualCost > 0 ? input.rawAnnualCost : 0;
  const gdp =
    Number.isFinite(input.jurisdictionGdp) && input.jurisdictionGdp > 0 ? input.jurisdictionGdp : 0;
  const share =
    typeof input.maxGdpShare === "number" &&
    Number.isFinite(input.maxGdpShare) &&
    input.maxGdpShare > 0
      ? input.maxGdpShare
      : DEFAULT_SUBSIDY_MAX_GDP_SHARE;
  if (raw <= 0) {
    return { cappedAnnualCost: 0, capAmount: gdp * share, budgetFillRatio: 1, capBound: false };
  }
  if (gdp <= 0) {
    return { cappedAnnualCost: raw, capAmount: raw, budgetFillRatio: 1, capBound: false };
  }
  const capAmount = gdp * share;
  if (raw <= capAmount) {
    return { cappedAnnualCost: raw, capAmount, budgetFillRatio: 1, capBound: false };
  }
  return {
    cappedAnnualCost: capAmount,
    capAmount,
    budgetFillRatio: capAmount / raw,
    capBound: true,
  };
}

/**
 * Computes effective subsidy margin/cost relief conditioned on both physical
 * capacity utilization and the jurisdiction's pro-rata budget fill ratio.
 * Idle shell sectors (0 utilization) receive zero relief.
 */
export function computeConditionedSubsidyModifier(input: {
  baseMarginBonusPp: number;
  utilizationRatio: number;
  budgetFillRatio: number;
}): number {
  const base =
    Number.isFinite(input.baseMarginBonusPp) && input.baseMarginBonusPp > 0
      ? input.baseMarginBonusPp
      : 0;
  const util = Number.isFinite(input.utilizationRatio)
    ? Math.max(0, Math.min(1, input.utilizationRatio))
    : 0;
  const fill = Number.isFinite(input.budgetFillRatio)
    ? Math.max(0, Math.min(1, input.budgetFillRatio))
    : 0;
  // Minimum 25% production activity required for meaningful relief; scales smoothly to 100%.
  const activityFactor = util <= 0 ? 0 : Math.min(1, util / 0.75);
  return base * activityFactor * fill;
}
