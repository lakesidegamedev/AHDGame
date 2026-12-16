import type { LedgerLeg } from "@/lib/ledger/types";

/**
 * Float tolerance for conservation checks. ε = max(0.01, 1e-9 × max|leg|):
 * a floor for tiny entries that scales with magnitude for large ones.
 */
export function epsilonFor(magnitudes: number[]): number {
  const maxMag = magnitudes.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return epsilonForMax(maxMag);
}

function epsilonForMax(maxMag: number) {
  return Math.max(0.01, 1e-9 * maxMag);
}

/** Entry balances when |Σ anchorAmount| < ε. */
export function isAnchorBalanced(legs: Pick<LedgerLeg, "anchorAmount">[]): boolean {
  let residual = 0;
  let maximum = 0;
  for (const leg of legs) {
    residual += leg.anchorAmount;
    maximum = Math.max(maximum, Math.abs(leg.anchorAmount));
  }
  return Math.abs(residual) < epsilonForMax(maximum);
}

/**
 * Native residual for each single-currency group. Cross-currency (FX) entries
 * legitimately don't net to zero natively — those are skipped. A same-currency
 * entry that doesn't net to zero natively is the t841 raw-foreign-as-local
 * signature. Returns the worst offending {currency, residual} or null.
 */
export function nativeImbalance(
  legs: Pick<LedgerLeg, "amount" | "currencyCode">[]
): { currencyCode: string; residual: number } | null {
  if (!legs.length) return null;
  const currencyCode = legs[0].currencyCode;
  let residual = 0;
  let maximum = 0;
  for (const leg of legs) {
    // A cross-currency entry need only balance in anchor units.
    if (leg.currencyCode !== currencyCode) return null;
    residual += leg.amount;
    maximum = Math.max(maximum, Math.abs(leg.amount));
  }
  return Math.abs(residual) >= epsilonForMax(maximum) ? { currencyCode, residual } : null;
}
