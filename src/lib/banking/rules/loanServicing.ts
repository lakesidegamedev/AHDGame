/**
 * One turn of servicing on a named loan, as pure data.
 *
 * The decision is one function of the loan, the cash the borrower can pay, and
 * the turn; the transition it returns carries the money legs, the loan-document
 * update guarded on the turn stamp, and the event. The journal lands it once.
 */

import { subsidyAccrual } from "./sba";
import { LOAN_DEFAULT_CREDIT_PENALTY_TURNS } from "./loanRecourse";
import type { BankLoan } from "@/lib/db/types/bank";
import { effectiveArrearsDefaultTurns, namedLoanInstalment } from "@/lib/banking/rules/loans";
import type {
  BankingTransition,
  TransitionLeg,
  TransitionProjection,
} from "@/lib/banking/rules/boundary";
import { oid } from "@/lib/banking/rules/boundary";

export type LoanServiceOutcome = "paid" | "delinquent" | "defaulted" | "closed";

export interface LoanServiceDecision {
  outcome: LoanServiceOutcome;
  /** What the borrower is charged this turn. */
  payment: number;
  interestPaid: number;
  principalPaid: number;
  /** Outstanding after the payment (before any write-off). */
  nextOutstanding: number;
  /** Unpaid interest carried into the next turn (0 on full payment or default). */
  nextUnpaidInterest?: number;
  /** Principal written off on default. */
  writtenOff: number;
  status: BankLoan["status"];
  arrearsTurns: number;
  /** What the lender's cash goes up by (the payment, when it lands). */
  bankCredit: number;
  /** Change to the bank's cached loan total. */
  totalLoansDelta: number;
}

export interface LoanServiceInput {
  loan: Pick<
    BankLoan,
    | "_id"
    | "outstanding"
    | "status"
    | "ratePercent"
    | "originatedTurn"
    | "termTurns"
    | "arrearsTurns"
    | "sbaSubsidyRatio"
    | "sbaLine"
    | "unpaidInterest"
  >;
  /** Cash the borrower holds in the loan currency right now. */
  borrowerAvailable: number;
  turn: number;
  /** Legislated extra arrears grace turns before default (neutral 0). */
  extraGraceTurns?: number;
}

/** Decide this turn's servicing without touching anything. */
export function decideLoanService(input: LoanServiceInput): LoanServiceDecision {
  const { loan, turn } = input;
  const defaultTurns = effectiveArrearsDefaultTurns(input.extraGraceTurns);
  const outstanding = Math.max(0, loan.outstanding ?? 0);
  if (outstanding <= 0) {
    return {
      outcome: "closed",
      payment: 0,
      interestPaid: 0,
      principalPaid: 0,
      nextOutstanding: 0,
      nextUnpaidInterest: 0,
      writtenOff: 0,
      status: "repaid",
      arrearsTurns: 0,
      bankCredit: 0,
      totalLoansDelta: 0,
    };
  }
  const { interestDue, principalDue, paymentDue, usedGraceStretch } = namedLoanInstalment(
    loan,
    turn,
    input.extraGraceTurns
  );
  const available = Math.max(
    0,
    Number.isFinite(input.borrowerAvailable) ? input.borrowerAvailable : 0
  );
  const payment = Math.min(paymentDue, available);

  if (payment < paymentDue - 1e-9) {
    const interestPaid = Math.min(payment, interestDue);
    const nextUnpaidInterest = Math.max(0, interestDue - interestPaid);
    const principalPaid = Math.max(0, payment - interestPaid);
    const nextOutstanding = Math.max(0, outstanding - principalPaid);
    const arrearsTurns = (loan.arrearsTurns ?? 0) + 1;
    if (arrearsTurns >= defaultTurns) {
      return {
        outcome: "defaulted",
        payment,
        interestPaid,
        principalPaid,
        nextOutstanding,
        nextUnpaidInterest: 0,
        writtenOff: nextOutstanding,
        status: "defaulted",
        arrearsTurns,
        bankCredit: payment,
        totalLoansDelta: -(principalPaid + nextOutstanding),
      };
    }
    return {
      outcome: "delinquent",
      payment,
      interestPaid,
      principalPaid,
      nextOutstanding,
      nextUnpaidInterest,
      writtenOff: 0,
      status: "arrears",
      arrearsTurns,
      bankCredit: payment,
      totalLoansDelta: -principalPaid,
    };
  }

  const principalPaid = Math.min(principalDue, outstanding);
  const nextOutstanding = Math.max(0, outstanding - principalPaid);
  if (nextOutstanding > 0 && usedGraceStretch && !loan.sbaLine) {
    const nextArrearsTurns = (loan.arrearsTurns ?? 0) + 1;
    if (nextArrearsTurns >= defaultTurns) {
      return {
        outcome: "defaulted",
        payment: paymentDue,
        interestPaid: interestDue,
        principalPaid,
        nextOutstanding,
        nextUnpaidInterest: 0,
        writtenOff: nextOutstanding,
        status: "defaulted",
        arrearsTurns: nextArrearsTurns,
        bankCredit: paymentDue,
        totalLoansDelta: -(principalPaid + nextOutstanding),
      };
    }
    return {
      outcome: "paid",
      payment: paymentDue,
      interestPaid: interestDue,
      principalPaid,
      nextOutstanding,
      nextUnpaidInterest: 0,
      writtenOff: 0,
      status: "arrears",
      arrearsTurns: nextArrearsTurns,
      bankCredit: paymentDue,
      totalLoansDelta: -principalPaid,
    };
  }
  return {
    outcome: "paid",
    payment: paymentDue,
    interestPaid: interestDue,
    principalPaid,
    nextOutstanding,
    nextUnpaidInterest: 0,
    writtenOff: 0,
    status: nextOutstanding <= 0 ? "repaid" : "current",
    arrearsTurns: 0,
    bankCredit: paymentDue,
    totalLoansDelta: -principalPaid,
  };
}

export interface LoanServiceTarget {
  collection: string;
  filter: Record<string, unknown>;
  path: string;
  note: string;
}

export interface LoanServiceTransitionInput extends LoanServiceInput {
  loan: LoanServiceInput["loan"] &
    Pick<
      BankLoan,
      "borrowerType" | "borrowerId" | "currency" | "constructionCollateral" | "charteredTurn"
    >;
  /** Where the payment lands: a live bank's vault, or the estate / insurer. */
  creditTarget: LoanServiceTarget;
  /** Count this payment only when its closed-estate claim is in the measured cohort. */
  trackInsuranceRecovery?: boolean;
  bankId: string;
  /** True when servicing an active bank charter (auto-blacklists defaulters). */
  autoBlacklist?: boolean;
  decision?: LoanServiceDecision;
}

export const loanServiceKey = (loanId: string, turn: number): string =>
  `loan-service:${loanId}:${turn}`;

/**
 * The transition for one turn of servicing. Its money legs are absent when
 * nothing is payable (a closed loan, a borrower with nothing), and the
 * loan-document projection is guarded on `lastProcessedTurn` so a second
 * pass in the same turn matches nothing and advances nothing.
 */
export function loanServiceTransition(input: LoanServiceTransitionInput): {
  decision: LoanServiceDecision;
  transition: BankingTransition;
} {
  const decision = input.decision ?? decideLoanService(input);
  const { loan, turn } = input;
  const loanId = loan._id.toString();
  const borrowerId = loan.borrowerId ? loan.borrowerId.toString() : null;

  const legs: TransitionLeg[] = [];
  if (decision.payment > 0 && borrowerId) {
    legs.push({
      kind: "debit",
      amount: decision.payment,
      collection: loan.borrowerType === "character" ? "characters" : "corporations",
      filter: { _id: oid(borrowerId) },
      path:
        loan.borrowerType === "character"
          ? `currencyBalances.personal.${loan.currency}`
          : "liquidCapital",
      ...(loan.borrowerType === "corporation" && decision.interestPaid > 0
        ? {
            inc: { [`bankLoanInterestPaidByTurn.${turn}`]: decision.interestPaid },
            set: { [`bankLoanInterestCurrencyByTurn.${turn}`]: loan.currency },
          }
        : {}),
      note: "borrower pays the instalment",
    });
    legs.push({
      kind: "credit",
      amount: decision.payment,
      collection: input.creditTarget.collection,
      filter: input.creditTarget.filter,
      path: input.creditTarget.path,
      note: input.creditTarget.note,
    });
  }

  const projections: TransitionProjection[] = [
    {
      collection: "bankLoans",
      filter: { _id: oid(loanId), lastProcessedTurn: { $ne: turn } },
      update: {
        ...subsidyAccrual(loan, decision.interestPaid),
        $set: {
          outstanding: decision.nextOutstanding,
          status: decision.status,
          arrearsTurns: decision.arrearsTurns,
          lastProcessedTurn: turn,
          ...((decision.nextUnpaidInterest ?? 0) > 0 || (loan.unpaidInterest ?? 0) > 0
            ? { unpaidInterest: decision.nextUnpaidInterest ?? 0 }
            : {}),
          ...(decision.outcome === "defaulted"
            ? {
                defaultedAtTurn: turn,
                defaultReason: "missed_payments",
                writtenOffAmount: decision.writtenOff,
              }
            : {}),
        },
      },
      note: "the loan advances one turn",
    },
  ];

  if (
    decision.outcome === "defaulted" &&
    borrowerId &&
    (loan.borrowerType === "character" || loan.borrowerType === "corporation")
  ) {
    // Cross-bank default penalty mirrors bondDefaultCreditPenaltyUntilTurn so
    // borrowers cannot walk away from defaults and borrow again immediately.
    projections.push({
      collection: loan.borrowerType === "character" ? "characters" : "corporations",
      filter: { _id: oid(borrowerId) },
      update: {
        $set: {
          loanDefaultCreditPenaltyUntilTurn: turn + LOAN_DEFAULT_CREDIT_PENALTY_TURNS,
          lastLoanDefaultTurn: turn,
          lastLoanDefaultAmount: decision.nextOutstanding,
          ...(loan.borrowerType === "corporation" ? { lastBoardScandalTurn: turn } : {}),
        },
        $inc: {
          loanDefaultCount: 1,
          ...(loan.borrowerType === "corporation" ? { boardScandals: 1 } : {}),
        },
      },
      note: "stamp cross-bank loan default credit penalty on borrower",
    });

    // Auto-blacklist the defaulting borrower only at an active lending bank.
    if (
      input.autoBlacklist === true &&
      input.creditTarget.collection === "corporations" &&
      input.creditTarget.path === "bankCharter.cashReserves"
    ) {
      const blacklistField =
        loan.borrowerType === "character"
          ? "bankCharter.blacklist.characterIds"
          : "bankCharter.blacklist.corporationIds";
      projections.push({
        collection: "corporations",
        filter: {
          ...input.creditTarget.filter,
          "bankCharter.status": "active",
        },
        update: { $addToSet: { [blacklistField]: borrowerId } },
        note: "auto-blacklist defaulting borrower at the lending bank",
      });
    }
  }

  if (
    decision.totalLoansDelta !== 0 &&
    input.creditTarget.collection === "corporations" &&
    input.creditTarget.path === "bankCharter.cashReserves"
  ) {
    projections.push({
      collection: "corporations",
      filter: {
        ...input.creditTarget.filter,
        ...(loan.charteredTurn === undefined
          ? {}
          : { "bankCharter.charteredTurn": loan.charteredTurn }),
      },
      update: { $inc: { "bankCharter.totalLoans": decision.totalLoansDelta } },
      note: "Advance the named loan book under the original servicing receipt",
    });
  }

  if (
    input.trackInsuranceRecovery === true &&
    decision.payment > 0 &&
    input.creditTarget.collection === "depositInsuranceFunds" &&
    input.creditTarget.path === "balance"
  ) {
    projections.push({
      collection: "depositInsuranceFunds",
      filter: input.creditTarget.filter,
      update: { $inc: { measuredRecoveriesSincePricingStart: decision.payment } },
      note: "Record borrower cash recovered for a measured resolved insurance claim",
    });
  }

  if (loan.constructionCollateral && decision.status === "repaid") {
    projections.push({
      collection: "corporateSectors",
      filter: {
        _id: oid(String(loan.constructionCollateral.sectorId)),
        "constructionFinancing.claimId": loan.constructionCollateral.claimId,
        "constructionFinancing.status": "building",
        "constructionFinancing.escrowLocal": 0,
      },
      update: { $set: { "constructionFinancing.status": "released" } },
      note: "Release the construction pledge only after the final payment lands",
    });
  }
  if (loan.constructionCollateral && decision.status === "defaulted") {
    projections.push({
      collection: "corporateSectors",
      filter: {
        _id: oid(String(loan.constructionCollateral.sectorId)),
        "constructionFinancing.claimId": loan.constructionCollateral.claimId,
        "constructionFinancing.status": "building",
      },
      update: { $set: { "constructionFinancing.defaultedTurn": turn } },
      note: "Retain the capacity pledge for funded foreclosure after default",
    });
  }

  const eventKind =
    decision.outcome === "defaulted"
      ? "loan.defaulted"
      : decision.outcome === "delinquent"
        ? "loan.delinquent"
        : "loan.paid";

  return {
    decision,
    transition: {
      key: loanServiceKey(loanId, turn),
      kind: "loan_service",
      turn,
      currency: loan.currency,
      legs,
      projections,
      event: {
        kind: eventKind,
        command: "bank.loan.service",
        subjectType: "loan",
        subjectId: loanId,
        statusBefore: loan.status,
        statusAfter: decision.status,
        amount: decision.payment,
        meta: {
          borrowerType: loan.borrowerType,
          writtenOff: decision.writtenOff,
          arrearsTurns: decision.arrearsTurns,
          interestPaid: decision.interestPaid,
          principalPaid: decision.principalPaid,
        },
      },
    },
  };
}
