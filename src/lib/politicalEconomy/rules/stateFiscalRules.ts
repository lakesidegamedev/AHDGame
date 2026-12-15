/**
 * Pure state and regional fiscal sustainability, debt-spread pricing, and
 * population-weighted national reference rules.
 */

const STATE_BASE_BORROW_RATE = 0.05;
const STATE_MAX_RISK_SPREAD = 0.07;
const DEFAULT_STATE_DEBT_CEILING_GDP_RATIO = 0.45;

export interface StateDebtTerms {
  /** Annualized interest rate (0.05..0.12) scaling with state debt/GDP ratio. */
  annualInterestRate: number;
  /** Maximum permitted debt principal before unfunded shortfall forces service cuts. */
  borrowingCeiling: number;
  /** Debt-to-GDP ratio (e.g. 0.30 = 30% of state GDP). */
  debtToGdpRatio: number;
}

/**
 * Computes debt-priced state borrowing interest rate and statutory borrowing ceiling
 * so insolvent states cannot borrow infinitely at a flat 5%.
 */
export function computeStateDebtTerms(input: {
  principal: number;
  stateAnnualGdp: number;
  debtCeilingGdpRatio?: number;
}): StateDebtTerms {
  const principal = Number.isFinite(input.principal) && input.principal > 0 ? input.principal : 0;
  const gdp =
    Number.isFinite(input.stateAnnualGdp) && input.stateAnnualGdp > 0 ? input.stateAnnualGdp : 0;
  const ceilingRatio =
    typeof input.debtCeilingGdpRatio === "number" &&
    Number.isFinite(input.debtCeilingGdpRatio) &&
    input.debtCeilingGdpRatio > 0
      ? input.debtCeilingGdpRatio
      : DEFAULT_STATE_DEBT_CEILING_GDP_RATIO;

  if (gdp <= 0) {
    return {
      annualInterestRate: STATE_BASE_BORROW_RATE,
      borrowingCeiling: Number.POSITIVE_INFINITY,
      debtToGdpRatio: 0,
    };
  }

  const debtToGdpRatio = principal / gdp;
  // Spread starts ramping smoothly above 15% state debt/GDP up to +7% at/above ceiling.
  const stressFraction = Math.max(
    0,
    Math.min(1, (debtToGdpRatio - 0.15) / Math.max(0.1, ceilingRatio - 0.15))
  );
  const annualInterestRate =
    Math.round((STATE_BASE_BORROW_RATE + stressFraction * STATE_MAX_RISK_SPREAD) * 10_000) / 10_000;

  return {
    annualInterestRate,
    borrowingCeiling: gdp * ceilingRatio,
    debtToGdpRatio: Math.round(debtToGdpRatio * 10_000) / 10_000,
  };
}

/**
 * Computes a population-weighted national average across regions, falling back
 * to unweighted mean only when population weights are absent or zero.
 */
export function computePopulationWeightedAverage(
  regions: ReadonlyArray<{ value: number; population: number }>
): number {
  let weightedSum = 0;
  let totalPop = 0;
  let simpleSum = 0;
  let count = 0;
  for (const r of regions) {
    if (!Number.isFinite(r.value)) continue;
    count += 1;
    simpleSum += r.value;
    if (Number.isFinite(r.population) && r.population > 0) {
      weightedSum += r.value * r.population;
      totalPop += r.population;
    }
  }
  if (totalPop > 0) return weightedSum / totalPop;
  return count > 0 ? simpleSum / count : 0;
}
