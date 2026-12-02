import type { CurrencyCode } from "@/lib/constants/currencies";
import { LOAN_ORIGINATION_FEE_FRACTION, quoteLoanOrigination } from "./loanFees";

/** The widest spacing either balance can reach while trading this cash. */
export function npcBulkCashUnit(vault: number, pool: number): number {
  const combined = Math.max(0, vault) + pool;
  const unit = 2 ** (Math.floor(Math.log2(combined)) - 52);
  return Number.isFinite(unit) && unit > 0.005 ? unit : 0;
}

/** Leave any fraction smaller than the cash unit with the payer. */
export function truncateNpcBulkCash(amount: number, unit: number): number {
  return unit > 0 ? Math.trunc(amount / unit) * unit : amount;
}

export function npcBulkPrincipalAndCash(flow: number, currency: CurrencyCode, unit: number) {
  if (flow <= 0) {
    const cash = truncateNpcBulkCash(flow, unit);
    return { principal: cash, fee: 0, cash };
  }

  const { originationFee, proceeds } = quoteLoanOrigination(flow, currency);
  const cash = truncateNpcBulkCash(proceeds, unit);
  if (cash <= 0) return { principal: 0, fee: 0, cash: 0 };
  if (cash === proceeds) return { principal: flow, fee: originationFee, cash };

  const { originationFee: fee } = quoteLoanOrigination(
    cash / (1 - LOAN_ORIGINATION_FEE_FRACTION),
    currency,
    originationFee
  );
  return { principal: cash + fee, fee, cash };
}
