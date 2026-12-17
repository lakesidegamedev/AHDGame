import type { Corporation } from "@/lib/db/types/corporation";
import { maxPrincipalFromIncome } from "./lendingMath";
import { perTurnInterestOn, ARREARS_DEFAULT_TURNS } from "./loans";
import { SMALL_BUSINESS_MIN_LOAN_RATE_PERCENT } from "@/lib/mechanicalLaws/rules";

export const SBA_MAX_USD = 25_000_000;
export const SBA_STARTER_MAX_USD = 5_000_000;
export const SBA_STRESS_TERM = 72;
export interface SbaOffer {
  excludedLenders?: string[];
  benchmark: number;
  relief: number;
  multiplier: number;
  country: string;
}

export function corporateBenchmark(
  rows: readonly { principal: number; ratePercent: number }[],
  quotes: number[],
  prime: number
) {
  const valid = rows.filter(
    (r) => r.principal > 0 && r.ratePercent > 0 && Number.isFinite(r.ratePercent)
  );
  if (valid.length >= 3) {
    const total = valid.reduce((sum, r) => sum + r.principal, 0);
    return valid.reduce((sum, r) => sum + r.principal * r.ratePercent, 0) / total;
  }
  const sorted = quotes.filter((q) => q > 0 && Number.isFinite(q)).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length
    ? (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2
    : Math.max(0.1, prime + 3);
}

export function sbaRates(benchmark: number, relief: number, posted = benchmark) {
  const base = Math.max(0, benchmark);
  const discount = Math.max(0, relief);
  const floor =
    base <= SMALL_BUSINESS_MIN_LOAN_RATE_PERCENT ? base / 2 : SMALL_BUSINESS_MIN_LOAN_RATE_PERCENT;
  const reference = Math.max(floor, base - discount);
  const ceiling = base - 0.25;
  const line =
    discount === 0
      ? Math.max(base / 2, ceiling)
      : ceiling > reference
        ? Math.min(ceiling, reference + 0.5)
        : (base + reference) / 2;
  const gross = discount > 0 ? Math.min(base, posted) : posted;
  const borrower = Math.min(gross, Math.max(floor, gross - discount));
  return { line, borrower, subsidy: Math.max(0, gross - borrower) };
}

export function sbaRoom(input: {
  equity: number;
  equityCap: number;
  marketCap: number;
  debt: number;
  income: number;
  committed: number;
  rate: number;
  currencyLimit: number;
  drawn: number;
}) {
  const { equity, debt, income, committed, rate, currencyLimit, drawn } = input;
  if (!Object.values(input).every(Number.isFinite)) return 0;
  const cashFlow = maxPrincipalFromIncome({
    incomePerTurn: income,
    committedPaymentPerTurn: committed,
    ratePercent: rate,
    termTurns: SBA_STRESS_TERM,
  });
  // Only earnings-backed draws can use market value or the higher ceiling.
  const starter = Math.min(
    0.05 * equity - debt,
    currencyLimit * (SBA_STARTER_MAX_USD / SBA_MAX_USD) - drawn
  );
  const valueRoom = Math.max(0.25 * equity, 0.05 * input.marketCap) - debt;
  // The credit-tier limit already deducts existing debt.
  const earned = Math.min(valueRoom, input.equityCap, cashFlow);
  return Math.max(0, Math.floor(Math.min(currencyLimit - drawn, Math.max(starter, earned))));
}

export function sbaPayment(
  balance: number,
  carried: number,
  cash: number,
  rate: number,
  misses: number,
  automatic: boolean,
  protectedCash = Number.POSITIVE_INFINITY
) {
  const due = carried + (automatic ? perTurnInterestOn(balance, rate) : 0);
  const interest = Math.min(due, Math.max(0, cash));
  const principal = Math.min(
    balance,
    Math.max(0, cash - interest - (automatic ? protectedCash : 0))
  );
  const outstanding = balance - principal;
  const unpaidInterest = due - interest;
  const arrearsTurns = unpaidInterest > 0 ? misses + Number(automatic) : 0;
  const status =
    outstanding <= 0
      ? "repaid"
      : arrearsTurns >= ARREARS_DEFAULT_TURNS
        ? "defaulted"
        : arrearsTurns > 0
          ? "arrears"
          : "current";
  return { interest, principal, outstanding, unpaidInterest, arrearsTurns, status } as const;
}

export function subsidyAccrual(loan: { sbaSubsidyRatio?: number }, interest: number) {
  const amount = (loan.sbaSubsidyRatio ?? 0) * interest;
  return amount > 0 ? { $inc: { sbaDue: amount } } : {};
}

type Party = Pick<Corporation, "_id" | "userId" | "ceoId" | "ceoType" | "shareholders">;
export function relatedSbaLender(firm: Party, bank: Party) {
  return (
    String(firm._id) === String(bank._id) ||
    (!!bank.ceoId && String(bank.ceoId) === String(firm.ceoId)) ||
    (bank.ceoType !== "npp" &&
      firm.ceoType !== "npp" &&
      !!bank.userId &&
      String(bank.userId) === String(firm.userId)) ||
    [
      [firm, bank],
      [bank, firm],
    ].some(([owner, company]) =>
      company.shareholders?.some(
        (h) => h.shares > 0 && String(h.corporationId) === String(owner._id)
      )
    )
  );
}
