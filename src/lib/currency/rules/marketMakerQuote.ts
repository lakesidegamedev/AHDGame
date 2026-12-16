import type { CurrencyCode } from "@/lib/constants/currencies";
import { roundSavingsAmount } from "./savingsInterest";

/** Cap the quoted spend to an amount the source wallet can settle. */
export function resolveMarketMakerSpend(
  requested: number,
  available: number,
  currency: CurrencyCode
): { spend: number } | { error: string } {
  const tolerance = currency === "JPY" ? 1 : 0.02;
  if (!Number.isFinite(requested) || requested <= 0) {
    return { error: "Invalid amount" };
  }
  if (!Number.isFinite(available) || available < 0 || requested > available + tolerance) {
    return { error: `Insufficient ${currency} balance` };
  }
  const limit = Math.min(requested, available);
  const rounded = roundSavingsAmount(limit, currency);
  const spend =
    rounded <= limit
      ? rounded
      : roundSavingsAmount(rounded - (currency === "JPY" ? 1 : 0.01), currency);
  return spend > 0 && spend <= limit
    ? { spend }
    : { error: "Amount is below the source ledger precision" };
}

/** Destination credits are whole ledger units and must fit the net quote. */
export function marketMakerDestinationCredit(netAmount: number, crossRate: number): number {
  return Math.floor(netAmount * crossRate);
}
