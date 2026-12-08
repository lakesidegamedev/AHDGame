/** Supply agreement premiums and damages share one cash value at both exchange rates. */
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";

interface CashCurrency {
  currencyCode?: string;
  rate: number;
}

interface SupplyCashAccount extends CashCurrency {
  liquidCapitalLocal?: number;
  liquidCapitalAnchor?: number;
  premiumReserveAnchor?: number;
  deltaLocal: number;
}

/** Independent native rounding changes the value transferred between currencies. */
export function supplyCashLegs(
  anchorAmount: number,
  supplier: CashCurrency,
  buyer: CashCurrency,
  payerCashLimit = Infinity
) {
  const supplierRate = supplier.currencyCode ? supplier.rate : 1;
  const buyerRate = buyer.currencyCode ? buyer.rate : 1;
  if (
    !Number.isFinite(anchorAmount) ||
    ![supplierRate, buyerRate].every((rate) => Number.isFinite(rate) && rate > 0)
  )
    throw new Error("Supply settlement currency quote is unavailable");
  const supplierPays = anchorAmount < 0;
  const payerRate = supplierPays ? supplierRate : buyerRate;
  const recipientRate = supplierPays ? buyerRate : supplierRate;
  const owedAnchor = Math.abs(anchorAmount);
  const requestedLocal = owedAnchor * payerRate;
  const debitLocal = Math.min(requestedLocal, payerCashLimit);
  // Keep the capped debit in native units so an FX round trip cannot overdraw it.
  const paidAnchor = debitLocal < requestedLocal ? debitLocal / payerRate : owedAnchor;
  const creditLocal = recipientRate === payerRate ? debitLocal : paidAnchor * recipientRate;
  return {
    supplierLocal: supplierPays ? -debitLocal : creditLocal,
    buyerLocal: supplierPays ? -creditLocal : debitLocal,
    paidAnchor,
  };
}

function canPostLeg(account: SupplyCashAccount, leg: number): boolean {
  if (leg === 0 || !cashDeltaIsRepresented(account.deltaLocal, leg)) return false;
  const opening = account.liquidCapitalLocal;
  if (opening === undefined) return true;
  const netDelta = account.deltaLocal + leg;
  return (
    opening + netDelta >= 0 &&
    cashDeltaIsRepresented(opening, netDelta) &&
    cashDeltaIsRepresented(opening + account.deltaLocal, leg)
  );
}

/** Cap the payer's gross spend and accept the two cash legs together. */
export function planSupplyCashLegs(args: {
  netAnchor: number;
  supplier: SupplyCashAccount;
  buyer: SupplyCashAccount;
  spentLocal: number;
  minimumAnchor: number;
  premiumPayableShare: number;
}) {
  const { netAnchor, supplier, buyer, spentLocal, minimumAnchor, premiumPayableShare } = args;
  const payer = netAnchor < 0 ? supplier : buyer;
  const payerRate = payer.currencyCode ? payer.rate : 1;
  const opening = payer.liquidCapitalLocal ?? (payer.liquidCapitalAnchor ?? Infinity) * payerRate;
  const reserve = payer.premiumReserveAnchor;
  const spendable =
    netAnchor > 0 && reserve !== undefined && Number.isFinite(reserve)
      ? Math.max(0, opening - reserve * payerRate) * premiumPayableShare
      : opening;
  const remaining = Math.max(0, Math.min(spendable - spentLocal, opening + payer.deltaLocal));
  const legs = supplyCashLegs(netAnchor, supplier, buyer, remaining);
  if (
    legs.paidAnchor < minimumAnchor ||
    !canPostLeg(supplier, legs.supplierLocal) ||
    !canPostLeg(buyer, -legs.buyerLocal)
  )
    return undefined;
  return legs;
}
