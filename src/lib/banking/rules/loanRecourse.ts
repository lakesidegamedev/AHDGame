/**
 * Pure loan recourse rules: cross-bank default penalties, borrower credit
 * flags, repayable status checks, and CEO actions on delinquent or defaulted
 * loans (`restructure`, `write_off`, `forgive`).
 */
import type { BankLoan } from "@/lib/db/types/bank";

/** Two game-years (96 turns), matching bondDefaultCreditPenaltyUntilTurn. */
export const LOAN_DEFAULT_CREDIT_PENALTY_TURNS = 96;

/** Turns added to a loan's contract length when a CEO restructures it. */
export const LOAN_RESTRUCTURE_EXTRA_TURNS = 24;

/** Maximum contract term allowed after restructuring (matches named-loan cap). */
export const LOAN_RESTRUCTURE_MAX_TERM_TURNS = 120;

export type LoanAction = "restructure" | "write_off" | "forgive";

export interface BorrowerCreditFlag {
  active: boolean;
  penaltyUntilTurn: number | null;
  defaultCount: number;
}

export interface BorrowerPenaltyFields {
  loanDefaultCreditPenaltyUntilTurn?: number | null;
  loanDefaultCount?: number | null;
}

export function isLoanDefaultPenaltyActive(
  borrower: BorrowerPenaltyFields | null | undefined,
  currentTurn: number
): boolean {
  const until = borrower?.loanDefaultCreditPenaltyUntilTurn;
  return typeof until === "number" && Number.isFinite(until) && until > currentTurn;
}

export function borrowerCreditFlag(
  borrower: BorrowerPenaltyFields | null | undefined,
  currentTurn: number
): BorrowerCreditFlag {
  const active = isLoanDefaultPenaltyActive(borrower, currentTurn);
  const until = borrower?.loanDefaultCreditPenaltyUntilTurn;
  const count = borrower?.loanDefaultCount;
  return {
    active,
    penaltyUntilTurn: active && typeof until === "number" ? until : null,
    defaultCount: typeof count === "number" && Number.isFinite(count) && count > 0 ? count : 0,
  };
}

export function isRepayableLoanStatus(status: BankLoan["status"]): boolean {
  return status === "current" || status === "arrears" || status === "defaulted";
}

export type LoanActionDecision =
  | {
      ok: true;
      nextStatus: BankLoan["status"];
      set: Partial<BankLoan>;
      /** Amount to subtract from `bankCharter.totalLoans` (only when still counted on book). */
      totalLoansDelta: number;
      /** Whether clearing this loan should re-check and possibly lift borrower default penalty. */
      checkPenaltyClear: boolean;
    }
  | { ok: false; error: string };

export function decideLoanAction(
  loan: Pick<BankLoan, "status" | "outstanding" | "termTurns" | "originatedTurn" | "borrowerType">,
  action: LoanAction,
  turn: number
): LoanActionDecision {
  if (loan.borrowerType !== "character" && loan.borrowerType !== "corporation") {
    return { ok: false, error: "Actions apply only to named personal or corporate loans." };
  }
  if (loan.status !== "arrears" && loan.status !== "defaulted") {
    return { ok: false, error: "Only arrears or defaulted loans support this action." };
  }
  const outstanding = Math.max(0, Number.isFinite(loan.outstanding) ? loan.outstanding : 0);

  if (action === "restructure") {
    if (loan.status === "defaulted") {
      return {
        ok: false,
        error:
          "Defaulted loans cannot be restructured back to current without repayment. Have the borrower repay, or forgive/write off the balance.",
      };
    }
    if (outstanding <= 0) {
      return { ok: false, error: "Cannot restructure a loan with zero balance." };
    }
    const elapsed = Math.max(0, turn - (loan.originatedTurn ?? turn));
    const currentTerm = Math.max(loan.termTurns ?? 0, elapsed);
    if (currentTerm >= LOAN_RESTRUCTURE_MAX_TERM_TURNS) {
      return {
        ok: false,
        error: `Loan term is already at the ${LOAN_RESTRUCTURE_MAX_TERM_TURNS}-turn maximum and cannot be extended further.`,
      };
    }
    const nextTermTurns = Math.min(
      LOAN_RESTRUCTURE_MAX_TERM_TURNS,
      currentTerm + LOAN_RESTRUCTURE_EXTRA_TURNS
    );
    return {
      ok: true,
      nextStatus: "current",
      set: {
        status: "current",
        arrearsTurns: 0,
        termTurns: nextTermTurns,
        restructuredAtTurn: turn,
      },
      totalLoansDelta: 0,
      checkPenaltyClear: false,
    };
  }

  if (action === "write_off") {
    return {
      ok: true,
      nextStatus: "written_off",
      set: {
        status: "written_off",
        outstanding: 0,
        unpaidInterest: 0,
        arrearsTurns: 0,
        writtenOffAmount: outstanding,
        writtenOffAtTurn: turn,
      },
      totalLoansDelta: loan.status === "arrears" ? -outstanding : 0,
      checkPenaltyClear: false,
    };
  }

  return {
    ok: true,
    nextStatus: "repaid",
    set: {
      status: "repaid",
      outstanding: 0,
      unpaidInterest: 0,
      arrearsTurns: 0,
    },
    totalLoansDelta: loan.status === "arrears" ? -outstanding : 0,
    checkPenaltyClear: loan.status === "defaulted",
  };
}
