/**
 * Pure helpers for named-loan origination fee booking and optional end-of-turn
 * auto-upstreaming of surplus bank profit to the holding company.
 */

import type { BankCharter } from "@/lib/db/types/bank";

const finite = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/**
 * Named-loan origination fees withheld at disbursement that have not yet been
 * consumed into a bank's most recently published banking-turn income stamp.
 */
export function unbookedNamedLoanOriginationFees(
  charter: Pick<
    BankCharter,
    "namedLoanOriginationFeesPaidLifetime" | "namedLoanOriginationFeesBookedLifetime"
  >
): number {
  return Math.max(
    0,
    finite(charter.namedLoanOriginationFeesPaidLifetime) -
      finite(charter.namedLoanOriginationFeesBookedLifetime)
  );
}

/** Clamp a CEO-supplied auto-upstream percentage to the valid 0..100 integer range. */
export function clampAutoUpstreamPercent(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.min(100, Math.max(0, Math.round(raw)));
}

/**
 * Compute how much surplus cash to sweep to the holding company at the end of
 * a banking pass: `pct%` of positive net banking income, strictly capped at
 * the bank's `distributable` surplus over reserves and capital adequacy.
 */
export function computeAutoUpstreamAmount(input: {
  bankingIncome: number;
  autoUpstreamPercent: number | undefined;
  distributable: number;
}): number {
  const pct = clampAutoUpstreamPercent(input.autoUpstreamPercent);
  if (pct <= 0) return 0;
  const income = finite(input.bankingIncome);
  const distributable = Math.max(0, finite(input.distributable));
  if (!(income > 0) || !(distributable >= 1)) return 0;
  const desired = Math.floor(Math.min(distributable, (income * pct) / 100));
  return desired >= 1 ? desired : 0;
}
