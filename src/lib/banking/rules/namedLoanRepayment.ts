/**
 * Pure voluntary early repayment & payoff rules for named bank loans.
 *
 * Settles accrued unpaid arrears interest first, then reduces principal.
 * Paying off the remaining balance marks the loan `repaid` and releases any
 * construction pledge whose escrow has cleared.
 */

import { subsidyAccrual } from "./sba";
import type { BankLoan } from "@/lib/db/types/bank";
import type {
  BankingTransition,
  TransitionLeg,
  TransitionProjection,
} from "@/lib/banking/rules/boundary";
import { oid } from "@/lib/banking/rules/boundary";
import type { LoanServiceTarget } from "@/lib/banking/rules/loanServicing";
import { isRepayableLoanStatus } from "@/lib/banking/rules/loanRecourse";

export interface NamedLoanRepaymentDecision {
  payment: number;
  interestPaid: number;
  principalPaid: number;
  nextOutstanding: number;
  nextUnpaidInterest: number;
  status: BankLoan["status"];
  arrearsTurns: number;
  totalLoansDelta: number;
}

export interface NamedLoanRepaymentInput {
  loan: Pick<
    BankLoan,
    | "_id"
    | "bankCorporationId"
    | "borrowerType"
    | "borrowerId"
    | "currency"
    | "outstanding"
    | "sbaSubsidyRatio"
    | "unpaidInterest"
    | "status"
    | "arrearsTurns"
    | "charteredTurn"
    | "constructionCollateral"
  >;
  amount: number;
  borrowerAvailable: number;
  turn: number;
  creditTarget: LoanServiceTarget;
  trackInsuranceRecovery?: boolean;
  commandId: string;
  /** Atomic per-loan lock owner held by the caller while settling this repayment. */
  lockOwner?: string;
}

export type NamedLoanRepaymentResult =
  | { allowed: true; decision: NamedLoanRepaymentDecision; transition: BankingTransition }
  | { allowed: false; message: string };

export function decideNamedLoanRepayment(input: NamedLoanRepaymentInput): NamedLoanRepaymentResult {
  const { loan, turn, creditTarget, commandId } = input;
  if (loan.borrowerType !== "character" && loan.borrowerType !== "corporation") {
    return {
      allowed: false,
      message: "Only named personal or corporate loans can be repaid early.",
    };
  }
  if (!loan.borrowerId) {
    return { allowed: false, message: "Loan has no named borrower." };
  }
  if (!isRepayableLoanStatus(loan.status)) {
    return { allowed: false, message: "Only active or defaulted loans can be repaid." };
  }
  const outstanding = Math.max(0, Number.isFinite(loan.outstanding) ? loan.outstanding : 0);
  const unpaidInterest = Math.max(
    0,
    Number.isFinite(loan.unpaidInterest) ? (loan.unpaidInterest ?? 0) : 0
  );
  const totalPayoff = outstanding + unpaidInterest;
  if (!(totalPayoff > 0)) {
    return { allowed: false, message: "This loan has no remaining balance." };
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return { allowed: false, message: "Repayment amount must be a positive number." };
  }

  const payment = Math.min(input.amount, totalPayoff);
  const available = Math.max(
    0,
    Number.isFinite(input.borrowerAvailable) ? input.borrowerAvailable : 0
  );
  if (payment > available + 1e-9) {
    return {
      allowed: false,
      message: "Insufficient cash available to make that loan repayment.",
    };
  }

  const interestPaid = Math.min(payment, unpaidInterest);
  const nextUnpaidInterest = Math.max(0, unpaidInterest - interestPaid);
  const principalPaid = Math.min(outstanding, Math.max(0, payment - interestPaid));
  const nextOutstanding = Math.max(0, outstanding - principalPaid);
  const repaid = nextOutstanding <= 1e-9 && nextUnpaidInterest <= 1e-9;
  const cleanedOutstanding = repaid ? 0 : nextOutstanding;
  const cleanedUnpaidInterest = repaid ? 0 : nextUnpaidInterest;
  // Partial voluntary repayments reduce unpaid interest and/or principal, but
  // never clear arrears or reset the default clock — only full payoff closes
  // the loan as `repaid`; otherwise scheduled turn servicing clears arrears
  // once a full scheduled instalment is met.
  const status: BankLoan["status"] = repaid ? "repaid" : loan.status;
  const arrearsTurns = repaid ? 0 : (loan.arrearsTurns ?? 0);

  const loanId = loan._id.toString();
  const borrowerId = loan.borrowerId.toString();

  const legs: TransitionLeg[] = [
    {
      kind: "debit",
      amount: payment,
      collection: loan.borrowerType === "character" ? "characters" : "corporations",
      filter: { _id: oid(borrowerId) },
      path:
        loan.borrowerType === "character"
          ? `currencyBalances.personal.${loan.currency}`
          : "liquidCapital",
      ...(loan.borrowerType === "corporation" && interestPaid > 0
        ? {
            inc: { [`bankLoanInterestPaidByTurn.${turn}`]: interestPaid },
            set: { [`bankLoanInterestCurrencyByTurn.${turn}`]: loan.currency },
          }
        : {}),
      note: "borrower makes voluntary early loan repayment",
    },
    {
      kind: "credit",
      amount: payment,
      collection: creditTarget.collection,
      filter: creditTarget.filter,
      path: creditTarget.path,
      note: creditTarget.note,
    },
  ];

  const projections: TransitionProjection[] = [
    {
      collection: "bankLoans",
      filter: {
        _id: oid(loanId),
        status: loan.status,
        outstanding: loan.outstanding,
        unpaidInterest:
          loan.unpaidInterest === undefined ? { $exists: false } : loan.unpaidInterest,
        ...(input.lockOwner ? { constructionSettlementOwner: input.lockOwner } : {}),
      },
      update: {
        ...subsidyAccrual(loan, interestPaid),
        $set: {
          outstanding: cleanedOutstanding,
          status,
          arrearsTurns,
          ...(cleanedUnpaidInterest > 0 || unpaidInterest > 0
            ? { unpaidInterest: cleanedUnpaidInterest }
            : {}),
        },
      },
      note: "apply voluntary early loan repayment",
    },
  ];

  const totalLoansDelta = loan.status === "defaulted" ? 0 : -principalPaid;

  if (
    totalLoansDelta !== 0 &&
    creditTarget.collection === "corporations" &&
    creditTarget.path === "bankCharter.cashReserves"
  ) {
    projections.push({
      collection: "corporations",
      filter: {
        ...creditTarget.filter,
        ...(loan.charteredTurn === undefined
          ? {}
          : { "bankCharter.charteredTurn": loan.charteredTurn }),
      },
      update: { $inc: { "bankCharter.totalLoans": totalLoansDelta } },
      note: "reduce cached loan book after voluntary repayment",
    });
  }

  if (
    input.trackInsuranceRecovery === true &&
    payment > 0 &&
    creditTarget.collection === "depositInsuranceFunds" &&
    creditTarget.path === "balance"
  ) {
    projections.push({
      collection: "depositInsuranceFunds",
      filter: creditTarget.filter,
      update: { $inc: { measuredRecoveriesSincePricingStart: payment } },
      note: "record early repayment recovery for resolved insurance claim",
    });
  }

  if (loan.constructionCollateral && status === "repaid") {
    projections.push({
      collection: "corporateSectors",
      filter: {
        _id: oid(String(loan.constructionCollateral.sectorId)),
        "constructionFinancing.claimId": loan.constructionCollateral.claimId,
        "constructionFinancing.status": "building",
        "constructionFinancing.escrowLocal": 0,
        "constructionFinancing.sale": { $exists: false },
      },
      update: {
        $set: { "constructionFinancing.status": "released" },
        $unset: {
          "constructionFinancing.foreclosure": "",
          "constructionFinancing.defaultedTurn": "",
          ...(loan.status === "defaulted" ? { forSale: "" } : {}),
        },
      },
      note: "release construction pledge after early payoff",
    });
  }

  const decision: NamedLoanRepaymentDecision = {
    payment,
    interestPaid,
    principalPaid,
    nextOutstanding: cleanedOutstanding,
    nextUnpaidInterest: cleanedUnpaidInterest,
    status,
    arrearsTurns,
    totalLoansDelta,
  };

  return {
    allowed: true,
    decision,
    transition: {
      key: `loan-early-repay:${loanId}:${turn}:${commandId}`,
      kind: "loan_early_repay",
      turn,
      currency: loan.currency,
      legs,
      projections,
      event: {
        kind: "loan.paid",
        command: "bank.loan.repay",
        subjectType: "loan",
        subjectId: loanId,
        statusBefore: loan.status,
        statusAfter: status,
        amount: payment,
        meta: {
          earlyRepayment: true,
          borrowerType: loan.borrowerType,
          interestPaid,
          principalPaid,
          remainingOutstanding: cleanedOutstanding,
        },
      },
    },
  };
}
