/**
 * Tiered corporate dividend-received taxable inclusion (inspired by IRS IRC §243
 * Dividends-Received Deduction, tuned to discourage shadow cross-holding pyramids):
 *
 * - >= 80% ownership (consolidated subsidiary): 0.00 taxable (100% DRD — tax-free)
 * - 20%..79.9% (significant cross-holding):     0.75 taxable (25% DRD — extra drag on pyramids)
 * - < 20% (normal minority portfolio stake):    0.50 taxable (50% DRD — unchanged baseline)
 */
export const CONSOLIDATED_SUBSIDIARY_DRD_THRESHOLD_PERCENT = 80;
export const CROSS_HOLDING_DRD_THRESHOLD_PERCENT = 20;

export function intercorporateDividendTaxableFraction(ownershipPct: number): number {
  if (!Number.isFinite(ownershipPct) || ownershipPct < CROSS_HOLDING_DRD_THRESHOLD_PERCENT) {
    return 0.5;
  }
  if (ownershipPct >= CONSOLIDATED_SUBSIDIARY_DRD_THRESHOLD_PERCENT) {
    return 0;
  }
  return 0.75;
}
