/**
 * Loan arithmetic shared by origination, approval and the banking turn.
 *
 * Every number here used to have at least two homes: the instalment was
 * computed in `lendingMath.ts` for the DTI cap and again inline in the turn
 * for the actual charge, the investment-bank headroom rule lived in
 * origination but not in approval, and the NPC book constants sat in the
 * lending module with the servicing loop reading them from a turn file.
 */

import { clampWithUpperPriority as clamp } from "@/lib/numeric/rules";
import type { BankCharter, BankLoan } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { roundSavingsAmount } from "@/lib/currency/rules/savingsInterest";
import {
  getCashReserves,
  requiredReserves,
  type BalanceSheetOptions,
} from "@/lib/banking/rules/balanceSheet";
import { charterMay } from "@/lib/banking/rules/capabilities";
import { getLendableHeadroom } from "@/lib/banking/rules/reserves";
import { remainingLoanTurns } from "@/lib/banking/rules/lendingMath";
import { truncateNpcBulkCash } from "@/lib/banking/rules/npcBulkCash";

/** Provisional - consecutive shortfall turns before a named loan defaults. */
export const ARREARS_DEFAULT_TURNS = 8;

/** Floor on arrears turns before default under strict creditor laws. */
const MIN_ARREARS_DEFAULT_TURNS = 4;

/** Bounds on the legislated creditor-recovery multiplier. */
const DEFAULT_RECOVERY_MULT_MIN = 0.7;
const DEFAULT_RECOVERY_MULT_MAX = 1.4;

/** Effective arrears default threshold after a legislated grace-turn shift. */
export function effectiveArrearsDefaultTurns(extraGraceTurns = 0): number {
  const extra =
    typeof extraGraceTurns === "number" && Number.isFinite(extraGraceTurns)
      ? Math.round(extraGraceTurns)
      : 0;
  if (extra === 0) return ARREARS_DEFAULT_TURNS;
  return Math.max(MIN_ARREARS_DEFAULT_TURNS, ARREARS_DEFAULT_TURNS + extra);
}

/** Trim or raise a gross credit-loss rate by creditor recovery law (>1 lowers net loss). */
export function effectiveNpcDefaultRatePercent(
  baseDefaultRatePercent: number,
  defaultRecoveryMult = 1
): number {
  const base = Number.isFinite(baseDefaultRatePercent) ? Math.max(0, baseDefaultRatePercent) : 0;
  const mult =
    typeof defaultRecoveryMult === "number" && Number.isFinite(defaultRecoveryMult)
      ? clamp(defaultRecoveryMult, DEFAULT_RECOVERY_MULT_MIN, DEFAULT_RECOVERY_MULT_MAX)
      : 1;
  return mult === 1 ? base : base / mult;
}

/** Max fraction of the household target that can migrate or be lent each turn. */
export const MAX_NPC_FLOW_PER_TURN_FRACTION = 0.025;

/** Legacy reference for callers reading a pre-calibration loan quote. */
export const NPC_LOAN_BOOK_RATE_REFERENCE_PERCENT = 4;

/** Household demand starts tapering above prime plus this spread (pp). */
export const NPC_LOAN_BOOK_REFERENCE_SPREAD_PP = 2;

/** Provisional - volume sensitivity per pp above the rate reference. */
export const NPC_LOAN_BOOK_RATE_SENSITIVITY = 0.08;

/** Provisional - floor on the NPC volume rate factor. */
export const NPC_LOAN_BOOK_VOLUME_FACTOR_MIN = 0.2;

/** NPC household borrowing cannot exceed the bank's lendable deposits. */
export const NPC_LOAN_BOOK_VOLUME_FACTOR_MAX = 1;

/** Provisional - base expected default rate (percent) at the default reference rate. */
export const NPC_LOAN_BOOK_DEFAULT_BASE_PERCENT = 1.0;

/** Provisional - each pp of lending rate above this reference raises expected defaults. */
export const NPC_LOAN_BOOK_DEFAULT_RATE_REFERENCE_PERCENT = 6;

/** Provisional - default-rate sensitivity per pp above the default reference. */
export const NPC_LOAN_BOOK_DEFAULT_SENSITIVITY = 0.5;

/** Provisional - floor on expected NPC default rate (percent). */
export const NPC_LOAN_BOOK_DEFAULT_MIN_PERCENT = 0.5;

/** Provisional - ceiling on expected NPC default rate (percent). */
export const NPC_LOAN_BOOK_DEFAULT_MAX_PERCENT = 12;

export type NpcLoanBook = {
  volume: number;
  expectedDefaultRatePercent: number;
};

/**
 * Pure NPC household loan-book math.
 *
 * Demand depends on the lending spread over prime plus two percentage points.
 * Omitted prime preserves the legacy quote for older callers.
 * expectedDefaultRatePercent = clamp(BASE + max(0, rate - DEF_REF) * DEF_SENS, DEF_MIN, DEF_MAX)
 */
export function computeNpcLoanBook(
  lendableDeposits: number,
  lendingRatePercent: number,
  primeRatePercent?: number,
  defaultRecoveryMult = 1
): NpcLoanBook {
  const funding = Number.isFinite(lendableDeposits) && lendableDeposits > 0 ? lendableDeposits : 0;
  const rate = Number.isFinite(lendingRatePercent) ? lendingRatePercent : 0;
  const referenceRate =
    primeRatePercent === undefined
      ? NPC_LOAN_BOOK_RATE_REFERENCE_PERCENT
      : (Number.isFinite(primeRatePercent) ? primeRatePercent : 0) +
        NPC_LOAN_BOOK_REFERENCE_SPREAD_PP;

  const volumeFactor = clamp(
    1 - (rate - referenceRate) * NPC_LOAN_BOOK_RATE_SENSITIVITY,
    NPC_LOAN_BOOK_VOLUME_FACTOR_MIN,
    NPC_LOAN_BOOK_VOLUME_FACTOR_MAX
  );
  const volume = funding * volumeFactor;

  const baseDefaultRatePercent = clamp(
    NPC_LOAN_BOOK_DEFAULT_BASE_PERCENT +
      Math.max(0, rate - NPC_LOAN_BOOK_DEFAULT_RATE_REFERENCE_PERCENT) *
        NPC_LOAN_BOOK_DEFAULT_SENSITIVITY,
    NPC_LOAN_BOOK_DEFAULT_MIN_PERCENT,
    NPC_LOAN_BOOK_DEFAULT_MAX_PERCENT
  );
  const expectedDefaultRatePercent = effectiveNpcDefaultRatePercent(
    baseDefaultRatePercent,
    defaultRecoveryMult
  );

  return { volume, expectedDefaultRatePercent };
}

/** Apply a payment against outstanding. Returns the fields to merge onto the loan. */
export function applyLoanPayment(
  loan: Pick<BankLoan, "outstanding" | "status">,
  payment: number
): Pick<BankLoan, "outstanding" | "status"> {
  const pay = Number.isFinite(payment) && payment > 0 ? payment : 0;
  const nextOutstanding = Math.max(0, (loan.outstanding ?? 0) - pay);
  return {
    outstanding: nextOutstanding,
    status: nextOutstanding <= 0 ? "repaid" : loan.status === "arrears" ? "current" : loan.status,
  };
}

/** Mark a loan defaulted. Returns the fields to merge onto the loan. */
export function markLoanDefaulted(
  loan: Pick<BankLoan, "outstanding" | "status">
): Pick<BankLoan, "outstanding" | "status"> {
  return {
    outstanding: loan.outstanding,
    status: "defaulted",
  };
}

/**
 * Cash a bank may put behind a NEW named loan under its deposit/funding rule.
 *
 * A bank funded by deposits lends the lendable share of its deposit base after
 * the reserve requirement and the loans already out. A bank with no deposit
 * base (an investment charter) lends directly out of its remaining vault cash
 * (past loans already debited `cashReserves` when disbursed). One rule, read by
 * origination and by the CEO's later approval alike.
 */
export function namedLoanHeadroom(
  charter: Pick<
    BankCharter,
    "type" | "status" | "npcDeposits" | "playerDeposits" | "totalLoans" | "cashReserves"
  >,
  reserveRatio: number,
  options: BalanceSheetOptions = {}
): number {
  if (charterMay(charter, "acceptNpcFunding")) {
    return getLendableHeadroom(charter, reserveRatio, options);
  }
  return Math.max(0, getCashReserves(charter));
}

/**
 * Vault cash free to fund a new named loan without breaching the bank's
 * required reserves against deposits. Deposit-taking charters must keep
 * `requiredReserves` in the vault; non-deposit charters hold no deposit
 * reserve floor and may lend up to `cashReserves`.
 */
export function namedLoanAvailableCash(
  charter: Pick<BankCharter, "type" | "status" | "npcDeposits" | "playerDeposits" | "cashReserves">,
  reserveRatio: number,
  options: BalanceSheetOptions = {}
): number {
  const cash = getCashReserves(charter);
  if (!charterMay(charter, "acceptNpcFunding")) return cash;
  return Math.max(0, cash - requiredReserves(charter, reserveRatio, options));
}

/** Per-turn simple interest on a balance at an annual percent rate. */
export function perTurnInterestOn(balance: number, annualPercent: number): number {
  if (!(balance > 0) || !(annualPercent > 0)) return 0;
  return (balance * (annualPercent / 100)) / TURNS_PER_YEAR;
}

/**
 * Per-turn interest on a savings balance, rounded to the currency's minor
 * unit. Matches the central-bank savings pass so a balance earns the same
 * for a given rate whoever holds it.
 */
export function perTurnInterest(
  balance: number,
  annualPercent: number,
  currency: CurrencyCode
): number {
  const raw = perTurnInterestOn(balance, annualPercent);
  return raw > 0 ? roundSavingsAmount(raw, currency) : 0;
}

/**
 * How far a household stock may move toward its target in one turn: inflow
 * and outflow are both capped at a fraction of the larger of current and
 * target, so a book neither appears nor vanishes in a single pass.
 */
export function npcFlowDelta(current: number, target: number): number {
  const cur = Math.max(0, current);
  const desired = target - cur;
  const maxOutflow = MAX_NPC_FLOW_PER_TURN_FRACTION * cur;
  const maxInflow = MAX_NPC_FLOW_PER_TURN_FRACTION * Math.max(target, cur);
  return clamp(desired, -maxOutflow, maxInflow);
}

/** Limit household lending and repayment to the cash each payer can deliver. */
export function fundedNpcFlowDelta(
  current: number,
  target: number,
  funds: { cashReserves: number; requiredReserves: number; householdPool: number }
): number {
  const desired = npcFlowDelta(current, target);
  if (desired > 0) {
    return Math.min(desired, Math.max(0, funds.cashReserves - funds.requiredReserves));
  }
  return Math.max(desired, -Math.max(0, funds.householdPool));
}

/** One turn of an NPC household tranche, as cash and book movement. */
export interface NpcBulkInstalment {
  /** Principal the household pool repaid this turn. */
  principal: number;
  /** Interest the household pool paid this turn. */
  interest: number;
  /** Principal written off this turn. Defaults destroy loan asset, not cash. */
  writtenOff: number;
  /** Outstanding after the repayment and the write-off. */
  outstanding: number;
  /** Cash that left the household pool. */
  collected: number;
}

/**
 * One turn of servicing on a household book tranche.
 *
 * The household pool is the only source of repayment, so both the interest
 * and the principal are capped by what it holds. Kept as plain data because a
 * dead bank's tranches are decided against one running pool per currency,
 * whichever shell drives the turn.
 */
export function npcBulkInstalment(input: {
  outstanding: number;
  ratePercent: number;
  defaultRatePercent: number;
  currency: CurrencyCode;
  householdPool: number;
  /** Cash grid of the pool and destination; keeps every moved amount exact. */
  cashUnit?: number;
}): NpcBulkInstalment {
  const current = Math.max(0, input.outstanding);
  const pool = Math.max(0, input.householdPool);
  const unit =
    Number.isFinite(input.cashUnit) && (input.cashUnit ?? 0) > 0.005
      ? (input.cashUnit as number)
      : 0;
  const principalDelta = fundedNpcFlowDelta(current, 0, {
    cashReserves: 0,
    requiredReserves: 0,
    householdPool: pool,
  });
  const grid = unit > 0 ? unit : 0.005;
  const wanted = Math.min(current, Math.max(0, -principalDelta));
  let principal = truncateNpcBulkCash(wanted, unit);
  if (principal < grid) {
    // A scheduled amount below the cash grid either rounds to no change against
    // the pool balance or is refused by cash preflight. Retire the balance in
    // one grid-aligned payment instead, or leave it for a turn the pool can pay.
    const deliverable = truncateNpcBulkCash(Math.min(current, pool), grid);
    principal = deliverable >= grid ? deliverable : 0;
  }
  const afterPrincipal = Math.max(0, current - principal);
  const interestDue = perTurnInterest(afterPrincipal, input.ratePercent, input.currency);
  const rawInterest = truncateNpcBulkCash(
    Math.min(interestDue, Math.max(0, pool - principal)),
    unit
  );
  // Keep interest grid-aligned when no principal moves or when interest is below
  // one grid step, so cash preflight never rejects a sub-grid debit.
  const interest =
    principal === 0 || rawInterest < grid
      ? rawInterest >= grid
        ? truncateNpcBulkCash(rawInterest, grid)
        : 0
      : rawInterest;
  const scheduledWriteOff = Math.min(
    afterPrincipal,
    (afterPrincipal * (input.defaultRatePercent / 100)) / TURNS_PER_YEAR
  );
  // A residue below one grid step can never be moved as cash, so write it off.
  const residualWriteOff = afterPrincipal > 0 && afterPrincipal < grid ? afterPrincipal : 0;
  const writtenOff = Math.min(afterPrincipal, scheduledWriteOff + residualWriteOff);
  const outstanding = Math.max(0, afterPrincipal - writtenOff);
  return { principal, interest, writtenOff, outstanding, collected: principal + interest };
}

export interface LoanInstalment {
  /** Total interest payable this turn (current turn interest + any carried unpaid interest). */
  interestDue: number;
  /** Simple interest accrued for this turn alone. */
  currentInterestDue: number;
  /** Unpaid interest carried forward from prior arrears turns. */
  unpaidInterestDue: number;
  principalDue: number;
  paymentDue: number;
  remainingTurns: number;
  /** True when remaining principal was stretched across arrears grace turns at/past maturity. */
  usedGraceStretch?: boolean;
}

/**
 * This turn's instalment on a named loan: simple interest on the outstanding
 * balance (plus any carried unpaid arrears interest) plus straight-line
 * principal over the turns left in the term.
 *
 * If a delinquent loan reaches or passes maturity while still inside the
 * arrears grace window, remaining principal is spread across the remaining
 * grace turns instead of demanding a 100% balloon on a single turn.
 */
export function namedLoanInstalment(
  loan: Pick<
    BankLoan,
    | "outstanding"
    | "ratePercent"
    | "originatedTurn"
    | "termTurns"
    | "arrearsTurns"
    | "sbaLine"
    | "unpaidInterest"
  >,
  turn: number,
  extraGraceTurns = 0
): LoanInstalment {
  const outstanding = Math.max(0, loan.outstanding ?? 0);
  const arrearsTurns = Math.max(0, Math.floor(loan.arrearsTurns ?? 0));
  const scheduledRemaining = remainingLoanTurns(loan.originatedTurn, loan.termTurns, turn);
  const pastMaturity = turn > loan.originatedTurn + loan.termTurns;
  const graceRemaining = Math.max(1, effectiveArrearsDefaultTurns(extraGraceTurns) - arrearsTurns);
  const remainingTurns =
    arrearsTurns > 0 && (pastMaturity || scheduledRemaining === 1)
      ? Math.max(scheduledRemaining, graceRemaining)
      : scheduledRemaining;
  const unpaidInterestDue = Math.max(
    0,
    Number.isFinite(loan.unpaidInterest) ? (loan.unpaidInterest ?? 0) : 0
  );
  const currentInterestDue = perTurnInterestOn(outstanding, loan.ratePercent);
  const interestDue = currentInterestDue + unpaidInterestDue;
  const principalDue = loan.sbaLine ? 0 : outstanding / remainingTurns;
  const usedGraceStretch =
    arrearsTurns > 0 &&
    (pastMaturity || scheduledRemaining === 1) &&
    remainingTurns > scheduledRemaining;
  return {
    interestDue,
    currentInterestDue,
    unpaidInterestDue,
    principalDue,
    paymentDue: interestDue + principalDue,
    remainingTurns,
    usedGraceStretch,
  };
}
