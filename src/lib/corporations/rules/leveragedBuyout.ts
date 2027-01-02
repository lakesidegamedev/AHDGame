/**
 * Pure bank-backed leveraged buyout (LBO) underwriting rules (S#218).
 * Portable: no database, clock, rng, env, or network access.
 */

export const LBO_MIN_BUYER_EQUITY_SHARE = 0.15;
export const LBO_MAX_DEBT_TO_EBITDA = 6.0;
const LBO_MAX_DEBT_TO_EBITDA_MIN = 3.0;
const LBO_MAX_DEBT_TO_EBITDA_MAX = 9.0;
export const LBO_MIN_INTEREST_COVERAGE = 1.5;
const TAKEOVER_PREMIUM_RATE_MIN = 0.1;
const TAKEOVER_PREMIUM_RATE_MAX = 0.6;

/** Effective LBO leverage ceiling after a legislated takeover-premium offset (pp). */
export function effectiveLboMaxDebtToEbitda(takeoverPremiumOffsetPp = 0): number {
  const offset =
    typeof takeoverPremiumOffsetPp === "number" && Number.isFinite(takeoverPremiumOffsetPp)
      ? takeoverPremiumOffsetPp
      : 0;
  if (offset === 0) return LBO_MAX_DEBT_TO_EBITDA;
  return Math.max(
    LBO_MAX_DEBT_TO_EBITDA_MIN,
    Math.min(LBO_MAX_DEBT_TO_EBITDA_MAX, LBO_MAX_DEBT_TO_EBITDA - offset / 5)
  );
}

/** Effective hostile-takeover buyout premium rate after a legislated offset (pp). */
export function effectiveTakeoverPremiumRate(
  basePremiumRate: number,
  takeoverPremiumOffsetPp = 0
): number {
  const offset =
    typeof takeoverPremiumOffsetPp === "number" && Number.isFinite(takeoverPremiumOffsetPp)
      ? takeoverPremiumOffsetPp
      : 0;
  if (offset === 0) return basePremiumRate;
  return Math.max(
    TAKEOVER_PREMIUM_RATE_MIN,
    Math.min(TAKEOVER_PREMIUM_RATE_MAX, basePremiumRate + offset / 100)
  );
}

export type LboRejection =
  | "invalid_purchase_price"
  | "insufficient_equity_share"
  | "leverage_cap_exceeded"
  | "insufficient_interest_coverage";

/** New debt two companies can carry between them on their joint yearly earnings. */
export function leveragedBuyoutDebtRoom(
  annualEarnings: number,
  existingDebt: number,
  takeoverPremiumOffsetPp = 0
): number {
  return Math.max(
    0,
    Math.max(0, annualEarnings) * effectiveLboMaxDebtToEbitda(takeoverPremiumOffsetPp) -
      existingDebt
  );
}

/** Opening loan offer: the cash shortfall, kept inside the share a bank will fund. */
export function suggestedTakeoverLoan(price: number, cash: number): number {
  const ceiling = price * (1 - LBO_MIN_BUYER_EQUITY_SHARE);
  const shortfall = price - Math.max(0, cash);
  return Math.floor(Math.min(ceiling, shortfall > 0 ? shortfall * 1.02 : ceiling));
}

export interface LboUnderwritingInput {
  purchasePrice: number;
  buyerEquityCash: number;
  buyerAnnualEbitda: number;
  targetAnnualEbitda: number;
  existingBuyerDebt: number;
  existingTargetDebt: number;
  annualInterestRate: number;
  /** Legislated takeover-premium offset (pp): >0 tightens leverage cap, <0 loosens it. */
  takeoverPremiumOffsetPp?: number;
}

export interface LboUnderwritingDecision {
  approved: boolean;
  debtRequired: number;
  equityShare: number;
  combinedAnnualEbitda: number;
  proFormaDebtToEbitda: number;
  interestCoverage: number;
  maxDebtSupported: number;
  rejectionReasons: LboRejection[];
}

/**
 * Judges the loan behind a leveraged buyout on the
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
  const maxDebtToEbitda = effectiveLboMaxDebtToEbitda(input.takeoverPremiumOffsetPp);
  const maxDebtSupported = leveragedBuyoutDebtRoom(
    combinedAnnualEbitda,
    existingDebt,
    input.takeoverPremiumOffsetPp
  );

  const rejectionReasons: LboRejection[] = [];
  if (price <= 0) rejectionReasons.push("invalid_purchase_price");
  if (equityShare < LBO_MIN_BUYER_EQUITY_SHARE) rejectionReasons.push("insufficient_equity_share");
  if (proFormaDebtToEbitda > maxDebtToEbitda) rejectionReasons.push("leverage_cap_exceeded");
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
