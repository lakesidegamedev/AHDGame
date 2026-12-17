/**
 * Client-safe pure corporate loan underwriting rules: credit-tiered loan rate
 * spread, credit-tiered equity leverage backstop, and pre-debt-service cash
 * flow extraction from corporation history.
 *
 * Shared by the banking rules boundary (`decide.ts`) and the `/banking` loan
 * quote modal so previews always match execution.
 */

export type CreditTierKey = "AAA" | "AA" | "A" | "BBB" | "BB" | "B" | "CCC" | "CC" | "C" | "D";

function normalizeRating(creditRating: string | undefined | null): string | undefined {
  if (!creditRating) return undefined;
  const trimmed = creditRating.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Risk-based corporate loan spread (percentage points) added above a bank's
 * posted lending rate based on the borrowing corporation's credit rating.
 *
 * - AAA / AA: +0.0 pp (prime corporate borrowers)
 * - A / BBB:  +0.5 pp (investment grade)
 * - BB:       +1.5 pp (sub-investment grade)
 * - B / CCC+: +3.0 pp (speculative / distressed)
 * - Unrated:  +0.0 pp (preserves legacy unrated fixtures / brand-new firms)
 */
export function corporateLoanSpreadPp(creditRating?: string | null): number {
  const rating = normalizeRating(creditRating);
  if (!rating) return 0;
  if (rating === "AAA" || rating === "AA") return 0;
  if (rating === "A" || rating === "BBB") return 0.5;
  if (rating === "BB") return 1.5;
  return 3.0;
}

/**
 * Maximum total-debt-to-net-book-equity multiple permitted for a corporation
 * taking a new private-bank loan.
 *
 * - AAA / AA: 2.0× net book equity
 * - A:        1.5× net book equity
 * - BBB:      1.25× net book equity (also the default for unrated firms)
 * - BB:       0.75× net book equity
 * - B / CCC+: 0.5× net book equity
 */
export function corporateEquityLeverageMultiple(creditRating?: string | null): number {
  const rating = normalizeRating(creditRating);
  if (!rating) return 1.25;
  if (rating === "AAA" || rating === "AA") return 2.0;
  if (rating === "A") return 1.5;
  if (rating === "BBB") return 1.25;
  if (rating === "BB") return 0.75;
  return 0.5;
}

/**
 * Cap 4 (balance-sheet leverage backstop): maximum new loan principal a
 * corporation may take without pushing total debt (`existingTotalDebt + new`)
 * above `multiple(creditRating) × netBookEquity`.
 */
export function maxPrincipalFromEquity(input: {
  netBookEquity: number;
  existingTotalDebt: number;
  creditRating?: string | null;
}): number {
  const equity = Math.max(0, Number.isFinite(input.netBookEquity) ? input.netBookEquity : 0);
  const existing = Math.max(
    0,
    Number.isFinite(input.existingTotalDebt) ? input.existingTotalDebt : 0
  );
  const multiple = corporateEquityLeverageMultiple(input.creditRating);
  const maxTotalDebt = equity * multiple;
  return Math.max(0, maxTotalDebt - existing);
}

/**
 * Per-turn after-tax cash flow available for debt service (before discretionary
 * dividends and before debt service) reconstructed from a `corporationHistory`
 * row. Falls back gracefully to `row.income` on legacy/minimal test rows.
 */
export function preDebtServiceCorpIncome(row: {
  income?: number;
  dividendPaidPerTurn?: number;
  settledBondCouponIncome?: number;
  perTurnBondCouponIncome?: number;
}): number {
  const base = typeof row.income === "number" && Number.isFinite(row.income) ? row.income : 0;
  const dividends =
    typeof row.dividendPaidPerTurn === "number" && Number.isFinite(row.dividendPaidPerTurn)
      ? Math.max(0, row.dividendPaidPerTurn)
      : 0;
  const rawCoupon = row.settledBondCouponIncome ?? row.perTurnBondCouponIncome;
  const couponIncome =
    typeof rawCoupon === "number" && Number.isFinite(rawCoupon) ? Math.max(0, rawCoupon) : 0;
  return base + dividends + couponIncome;
}
