/**
 * The four debt figures a comparison card needs, from one breakdown.
 *
 * The effective rate and the trend come from `explainSovereignRate`, the same
 * composer the rollover and the budget page use. The five-year ratio chains the
 * debt-dynamics identity at the rate the path is actually priced at, so the
 * figure shown here cannot disagree with the budget page chart.
 *
 * Pure: budget ratios in, display percentages out.
 */

import { explainSovereignRate, type SovereignRateInputs } from "@/lib/budget/rules/sovereignRate";
import {
  nominalGrowthFromReal,
  projectDebtPathHorizon,
  type DebtTrajectory,
} from "@/lib/budget/rules/sovereignDebtSustainability";

/** How far the comparison card projects. */
export const DEBT_OUTLOOK_HORIZON_YEARS = 5;

export interface DebtOutlook {
  /** What the sovereign pays today, after confidence and trajectory premiums. */
  effectiveRatePct: number;
  /** Debt/GDP five years on, holding today's primary balance and rates. */
  projectedDebtToGdpPct: number;
  trajectory: DebtTrajectory;
  /** Primary balance that holds the ratio flat, as a signed percent of GDP. */
  stabilisingPrimaryBalancePct: number;
  /** Ladder rate the projection rolls over at, before premiums. */
  basisRatePct: number;
}

export function buildDebtOutlook(
  inputs: SovereignRateInputs,
  rate = explainSovereignRate(inputs)
): DebtOutlook | null {
  const debtToGdpRatio = inputs.debtToGdpRatio;
  if (!Number.isFinite(debtToGdpRatio) || debtToGdpRatio <= 0) return null;

  // Rollover priced at the path's own basis, not the premium-laden effective
  // rate: premiums signal direction, they are not a compounding cost.
  const horizon = projectDebtPathHorizon(
    {
      debtToGdp: debtToGdpRatio,
      primaryBalanceToGdp: inputs.primaryBalanceToGdp,
      nominalGrowthPct: nominalGrowthFromReal(inputs.realGrowthPct, inputs.inflationPct),
      interestRatePct: rate.afterImfCapRate * 100,
    },
    DEBT_OUTLOOK_HORIZON_YEARS
  );
  const last = horizon[horizon.length - 1];

  return {
    effectiveRatePct: rate.effectiveRate * 100,
    projectedDebtToGdpPct: last.debtToGdp * 100,
    trajectory: rate.path.trajectory,
    stabilisingPrimaryBalancePct: rate.path.stabilisingPrimaryBalanceToGdp * 100,
    basisRatePct: rate.afterImfCapRate * 100,
  };
}
