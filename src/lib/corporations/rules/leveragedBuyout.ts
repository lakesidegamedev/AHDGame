/**
 * Pure bank-backed leveraged buyout (LBO) underwriting rules (S#218).
 * Portable: no database, clock, rng, env, or network access.
 */

export const LBO_MIN_BUYER_EQUITY_SHARE = 0.15;
export const LBO_MAX_DEBT_TO_EBITDA = 6.0;
export const LBO_MIN_INTEREST_COVERAGE = 1.5;

export interface LboUnderwritingInput {
  purchasePrice: number;
  buyerEquityCash: number;
  buyerAnnualEbitda: number;
  targetAnnualEbitda: number;
  existingBuyerDebt: number;
  existingTargetDebt: number;
  annualInterestRate: number;
}

export interface LboUnderwritingDecision {
  approved: boolean;
  debtRequired: number;
  equityShare: number;
  combinedAnnualEbitda: number;
  proFormaDebtToEbitda: number;
  interestCoverage: number;
  maxDebtSupported: number;
  rejectionReasons: string[];
}

/**
 * Evaluates a bank commitment letter request for a leveraged buyout using
 * buyer equity floor (>= 15%), pro-forma leverage (<= 6.0x EBITDA), and
 * interest coverage (>= 1.5x).
 */
export function evaluateLeveragedBuyout(input: LboUnderwritingInput): LboUnderwritingDecision {
  const price = Math.max(0, Number.isFinite(input.purchasePrice) ? input.purchasePrice : 0);
  const equity = Math.max(0, Number.isFinite(input.buyerEquityCash) ? input.buyerEquityCash : 0);
  const buyerEbitda = Math.max(
    0,
    Number.isFinite(input.buyerAnnualEbitda) ? input.buyerAnnualEbitda : 0
  );
  const targetEbitda = Math.max(
    0,
    Number.isFinite(input.targetAnnualEbitda) ? input.targetAnnualEbitda : 0
  );
  const existingDebt =
    Math.max(0, Number.isFinite(input.existingBuyerDebt) ? input.existingBuyerDebt : 0) +
    Math.max(0, Number.isFinite(input.existingTargetDebt) ? input.existingTargetDebt : 0);
  const rate = Math.max(
    0.01,
    Number.isFinite(input.annualInterestRate) ? input.annualInterestRate : 0.08
  );

  const debtRequired = Math.max(0, price - equity);
  const equityShare = price > 0 ? equity / price : 0;
  const combinedAnnualEbitda = buyerEbitda + targetEbitda;
  const totalProFormaDebt = existingDebt + debtRequired;
  const proFormaDebtToEbitda =
    combinedAnnualEbitda > 0 ? totalProFormaDebt / combinedAnnualEbitda : Infinity;
  const annualDebtInterest = totalProFormaDebt * rate;
  const interestCoverage =
    annualDebtInterest > 0 ? combinedAnnualEbitda / annualDebtInterest : Infinity;
  const maxDebtSupported = Math.max(
    0,
    combinedAnnualEbitda * LBO_MAX_DEBT_TO_EBITDA - existingDebt
  );

  const rejectionReasons: string[] = [];
  if (price <= 0) rejectionReasons.push("invalid_purchase_price");
  if (equityShare < LBO_MIN_BUYER_EQUITY_SHARE) rejectionReasons.push("insufficient_equity_share");
  if (proFormaDebtToEbitda > LBO_MAX_DEBT_TO_EBITDA) rejectionReasons.push("leverage_cap_exceeded");
  if (interestCoverage < LBO_MIN_INTEREST_COVERAGE) {
    rejectionReasons.push("insufficient_interest_coverage");
  }

  return {
    approved: rejectionReasons.length === 0,
    debtRequired: Math.round(debtRequired * 100) / 100,
    equityShare: Math.round(equityShare * 10000) / 10000,
    combinedAnnualEbitda: Math.round(combinedAnnualEbitda * 100) / 100,
    proFormaDebtToEbitda: Number.isFinite(proFormaDebtToEbitda)
      ? Math.round(proFormaDebtToEbitda * 100) / 100
      : Infinity,
    interestCoverage: Number.isFinite(interestCoverage)
      ? Math.round(interestCoverage * 100) / 100
      : Infinity,
    maxDebtSupported: Math.round(maxDebtSupported * 100) / 100,
    rejectionReasons,
  };
}
