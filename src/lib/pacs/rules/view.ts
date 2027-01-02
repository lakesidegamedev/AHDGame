import {
  COUNTRY_CURRENCY_MAP,
  CURRENCY_SYMBOLS,
  type CurrencyCode,
} from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { currencySymbolSep } from "@/lib/currency/symbolSep";
import { formatMoney, formatMoneyDelta } from "@/lib/ui/numbers";
import { clampDisbursementPct } from "./contributions";
import { applyScrutinyIncrease } from "./scrutiny";

export type PacLedgerCategory = "contribution" | "sway" | "ad" | "payout";

const PRESIDENTIAL_ELECTION_TYPES = new Set(["president", "uachtaran", "special_president"]);

export function isPresidentialElectionType(electionType: string): boolean {
  return PRESIDENTIAL_ELECTION_TYPES.has(electionType);
}

function pacCurrencyCode(countryId: string | null | undefined): CurrencyCode {
  if (!countryId) return "USD";
  const key = countryId.toUpperCase() as CountryId;
  return COUNTRY_CURRENCY_MAP[key] ?? "USD";
}

export function pacCurrencySymbol(countryId: string | null | undefined): string {
  const code = pacCurrencyCode(countryId);
  const symbol = CURRENCY_SYMBOLS[code] ?? "$";
  return `${symbol}${currencySymbolSep(symbol)}`;
}

/**
 * Format an amount already denominated in the political group's local currency.
 * Never multiplies by FX; only applies grouping, compact suffixes, and symbol.
 */
export function formatPacMoney(
  amount: number,
  countryId: string | null | undefined,
  options?: { compact?: boolean; signed?: boolean }
): string {
  const symbol = pacCurrencySymbol(countryId);
  if (options?.signed) {
    return formatMoneyDelta(amount, { symbol, compact: options.compact });
  }
  return formatMoney(amount, { symbol, compact: options?.compact });
}

export function projectPayoutSplit(
  unallocatedReceipts: number,
  disbursementPct: number,
  maxDisbursementPct: number
): { totalPool: number; toPlayerDonors: number; keptInTreasury: number } {
  const totalPool =
    Number.isFinite(unallocatedReceipts) && unallocatedReceipts > 0
      ? Math.round(unallocatedReceipts)
      : 0;
  const pct = clampDisbursementPct(disbursementPct, maxDisbursementPct);
  const toPlayerDonors = Math.min(totalPool, Math.round(totalPool * pct));
  return {
    totalPool,
    toPlayerDonors,
    keptInTreasury: totalPool - toPlayerDonors,
  };
}

export function projectScrutinyImpact(
  currentScrutiny: number,
  delta: number,
  threshold: number,
  alreadyRestricted: boolean
): { nextScrutiny: number; triggersRestriction: boolean } {
  const nextScrutiny = applyScrutinyIncrease(currentScrutiny, delta);
  return {
    nextScrutiny,
    triggersRestriction: !alreadyRestricted && nextScrutiny >= threshold,
  };
}

export function raceSpendSummary(
  perRaceSpendCap: number,
  spent: number
): { cap: number; spent: number; remaining: number } {
  const cap =
    Number.isFinite(perRaceSpendCap) && perRaceSpendCap > 0 ? Math.round(perRaceSpendCap) : 0;
  const used = Number.isFinite(spent) && spent > 0 ? Math.round(spent) : 0;
  return {
    cap,
    spent: used,
    remaining: Math.max(0, cap - used),
  };
}

export function ledgerCategoryForType(type: string): PacLedgerCategory {
  if (type === "contribution" || type === "npp_affiliate_income" || type === "sponsor_gift")
    return "contribution";
  if (type === "ad_spend") return "ad";
  if (type === "disbursement") return "payout";
  return "sway";
}
