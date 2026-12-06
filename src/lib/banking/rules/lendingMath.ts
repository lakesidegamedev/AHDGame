/**
 * Named-loan underwriting math. Client-safe: the hub form quotes the same
 * caps originateLoan enforces.
 */

import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

/** Character named-loan rate = posted lending rate + this spread (pp). */
export const CHARACTER_LOAN_SPREAD_PP = 1.5;

/**
 * Share of demonstrated per-turn cash flow that may go to total debt service
 * (existing & pending private-bank loans + corporate bond coupons + IMF
 * facility + the new loan). Raised from 35% to 40% alongside counting ALL
 * corporate debt obligations in the denominator so bond-issuing firms are
 * underwritten on a unified basis rather than on bank loans in isolation.
 */
export const NAMED_LOAN_DTI_MAX_FRACTION = 0.4;

/** Corp income is a short demonstrated window, not a one-turn spike. */
export const CORP_INCOME_AVERAGING_TURNS = 12;

/** Matches bankingTurn named-loan servicing: interest + straight-line principal. */
export function namedLoanPaymentDue(
  outstanding: number,
  ratePercent: number,
  remainingTurns: number
): number {
  const principal = Math.max(0, Number.isFinite(outstanding) ? outstanding : 0);
  const remaining = Math.max(1, Number.isFinite(remainingTurns) ? remainingTurns : 1);
  const rate = Number.isFinite(ratePercent) ? ratePercent : 0;
  const interestDue = (principal * (rate / 100)) / TURNS_PER_YEAR;
  return interestDue + principal / remaining;
}

/**
 * Instalments remaining on a named loan at `currentTurn`.
 *
 * A loan originated at turn T with term N makes its N instalments on turns
 * T+1 .. T+N inclusive: on turn T (quote before first servicing) all N turns
 * remain; on turn T+1 all N turns remain; on turn T+N exactly 1 turn remains.
 */
export function remainingLoanTurns(
  originatedTurn: number,
  termTurns: number,
  currentTurn: number
): number {
  const originated = Number.isFinite(originatedTurn) ? originatedTurn : currentTurn;
  const term = Math.max(1, Number.isFinite(termTurns) ? termTurns : 1);
  const now = Number.isFinite(currentTurn) ? currentTurn : originated;
  if (now <= originated) return term;
  return Math.max(1, originated + term - now + 1);
}

/**
 * Largest principal whose first-turn payment fits in leftover DTI budget.
 *
 * payment = P / term + P × (rate/100) / TURNS_PER_YEAR
 * leftover = dti × income − already-committed named-loan payments
 */
export function maxPrincipalFromIncome(input: {
  incomePerTurn: number;
  ratePercent: number;
  termTurns: number;
  committedPaymentPerTurn?: number;
  dtiFraction?: number;
}): number {
  const dti = input.dtiFraction ?? NAMED_LOAN_DTI_MAX_FRACTION;
  const income = Math.max(0, Number.isFinite(input.incomePerTurn) ? input.incomePerTurn : 0);
  if (input.committedPaymentPerTurn === Number.POSITIVE_INFINITY) return 0;
  const committed = Math.max(
    0,
    Number.isFinite(input.committedPaymentPerTurn) ? (input.committedPaymentPerTurn ?? 0) : 0
  );
  const budget = income * dti - committed;
  if (budget <= 0) return 0;
  const term = Math.max(1, Number.isFinite(input.termTurns) ? input.termTurns : 1);
  const rate = Number.isFinite(input.ratePercent) ? input.ratePercent : 0;
  const perUnit = 1 / term + rate / 100 / TURNS_PER_YEAR;
  if (!(perUnit > 0)) return 0;
  return budget / perUnit;
}

export function namedLoanPrincipalCap(input: {
  bankCashReserves: number;
  lendableHeadroom: number;
  incomeCap: number;
  equityCap?: number;
}): number {
  const cash = Math.max(0, Number.isFinite(input.bankCashReserves) ? input.bankCashReserves : 0);
  const headroom = Math.max(
    0,
    Number.isFinite(input.lendableHeadroom) ? input.lendableHeadroom : 0
  );
  const income = Math.max(0, Number.isFinite(input.incomeCap) ? input.incomeCap : 0);
  const equity =
    input.equityCap === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Number.isFinite(input.equityCap) ? input.equityCap : 0);
  return Math.min(cash, headroom, income, equity);
}

export type NamedLoanCapBind = "cashReserves" | "headroom" | "income" | "equity";

export function bindingNamedLoanCap(input: {
  bankCashReserves: number;
  lendableHeadroom: number;
  incomeCap: number;
  equityCap?: number;
}): NamedLoanCapBind {
  const cash = Math.max(0, Number.isFinite(input.bankCashReserves) ? input.bankCashReserves : 0);
  const headroom = Math.max(
    0,
    Number.isFinite(input.lendableHeadroom) ? input.lendableHeadroom : 0
  );
  const income = Math.max(0, Number.isFinite(input.incomeCap) ? input.incomeCap : 0);
  const equity =
    input.equityCap === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Number.isFinite(input.equityCap) ? input.equityCap : 0);
  const minVal = Math.min(cash, headroom, income, equity);
  if (cash <= minVal) return "cashReserves";
  if (headroom <= minVal) return "headroom";
  if (income <= minVal) return "income";
  return "equity";
}

/** Face amount in `to` given FX rates as local-per-anchor. Same currency is identity. */
export function convertFaceBetweenCurrencies(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  fromRate: number,
  toRate: number
): number {
  if (!Number.isFinite(amount)) return 0;
  if (fromCurrency === toCurrency) return Math.max(0, amount);
  if (!(fromRate > 0) || !(toRate > 0)) return 0;
  return (Math.max(0, amount) / fromRate) * toRate;
}
