/**
 * Corporate bond coupon tax base.
 *
 * Funded treasury-ledger worlds charge tax only on coupon cash the corporation
 * actually received last turn, so coupons still held in an issuer's arrears
 * stay untaxed until paid. Legacy worlds keep the accrued-entitlement basis.
 */
export interface BondCouponTaxInput {
  treasuryCashLedgerEnabled: boolean;
  /** Accrued coupon entitlement in the caller's unit (anchor per turn or local per day). */
  accruedCouponIncome: number;
  /** Coupon cash received last turn in the same unit as accruedCouponIncome. */
  receivedCouponIncome: number;
  taxMultiplier: number;
  federalRatePct: number;
}

export function bondCouponTaxableIncome(input: {
  treasuryCashLedgerEnabled: boolean;
  accruedCouponIncome: number;
  receivedCouponIncome: number;
}): number {
  const base = input.treasuryCashLedgerEnabled
    ? input.receivedCouponIncome
    : input.accruedCouponIncome;
  return Number.isFinite(base) ? Math.max(0, base) : 0;
}

/** Shared by the turn charge and the income-statement projection so they cannot drift. */
export function bondCouponFederalTax(input: BondCouponTaxInput): number {
  const multiplier = Number.isFinite(input.taxMultiplier) ? input.taxMultiplier : 0;
  const ratePct = Number.isFinite(input.federalRatePct) ? input.federalRatePct : 0;
  return bondCouponTaxableIncome(input) * multiplier * (ratePct / 100);
}
