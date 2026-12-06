/**
 * Shell for voluntary borrower early repayment/payoff and pending-request
 * cancellation on named bank loans.
 */

import { ObjectId, type Db } from "mongodb";
import type { BankLoan } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCurrentTurn } from "@/lib/currentTurn";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { oid } from "@/lib/banking/rules/boundary";
import { decideNamedLoanRepayment } from "@/lib/banking/rules/namedLoanRepayment";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { emitTx } from "@/lib/financialTxLog/emit";
import { findDeadBanksWithLoans, recoveryTargetFor } from "@/lib/banking/deadBankLoans";
import {
  acquireConstructionLoanLock,
  releaseConstructionLoanLock,
} from "@/lib/banking/constructionLoanLock";
import { rejectConstructionFinance } from "@/lib/banking/constructionFinance";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import type { LoanServiceTarget } from "@/lib/banking/rules/loanServicing";

export type RepayLoanResult =
  | {
      ok: true;
      loan: BankLoan;
      payment: number;
      interestPaid: number;
      principalPaid: number;
      remainingOutstanding: number;
    }
  | { ok: false; error: string };

export type CancelPendingLoanResult = { ok: true; loan: BankLoan } | { ok: false; error: string };

async function resolveCreditTarget(
  db: Db,
  loan: BankLoan
): Promise<{
  target: LoanServiceTarget;
  bankName: string;
  trackInsuranceRecovery: boolean;
}> {
  const bank = await corporationsCollection(db).findOne(
    { _id: loan.bankCorporationId },
    { projection: { name: 1, bankCharter: 1 } }
  );
  const bankName = bank?.name ?? "Lending bank";
  const charter = bank?.bankCharter;
  const activeSameEpoch =
    charter?.status === "active" &&
    (loan.charteredTurn === undefined || charter.charteredTurn === loan.charteredTurn);

  if (activeSameEpoch) {
    return {
      bankName,
      trackInsuranceRecovery: false,
      target: {
        collection: "corporations",
        filter: { _id: oid(loan.bankCorporationId.toHexString()) },
        path: "bankCharter.cashReserves",
        note: "early repayment reaches the lending bank",
      },
    };
  }

  const deadBanks = await findDeadBanksWithLoans(db);
  const match = deadBanks.find(
    (entry) =>
      entry.corporationId.equals(loan.bankCorporationId) &&
      (loan.charteredTurn === undefined || entry.charteredTurn === loan.charteredTurn)
  );
  if (match) {
    const raw = recoveryTargetFor(match);
    const idVal = raw.filter._id;
    return {
      bankName: match.name,
      trackInsuranceRecovery: match.resolved && match.measuredClaimTurn !== undefined,
      target: {
        collection: raw.collection,
        filter:
          idVal instanceof ObjectId ? { ...raw.filter, _id: oid(idVal.toHexString()) } : raw.filter,
        path: raw.path,
        note: raw.note,
      },
    };
  }

  // Fallback for wound-up lender with no live estate: route to currency insurer.
  return {
    bankName,
    trackInsuranceRecovery: false,
    target: {
      collection: "depositInsuranceFunds",
      filter: { _id: loan.currency },
      path: "balance",
      note: "early repayment recovery to currency deposit insurance fund",
    },
  };
}

/**
 * Voluntarily pay down or pay off an active named loan (`current` or `arrears`).
 * Authorization must be verified by the calling route before invoking this shell.
 */
export async function repayNamedLoan(
  db: Db,
  loanId: ObjectId,
  amount: number,
  commandId: string = new ObjectId().toHexString()
): Promise<RepayLoanResult> {
  const initialLoan = await bankLoansCollection(db).findOne({ _id: loanId });
  if (!initialLoan) return { ok: false, error: "Loan not found" };
  if (initialLoan.status !== "current" && initialLoan.status !== "arrears") {
    return { ok: false, error: "Only active loans can be repaid." };
  }
  if (!initialLoan.borrowerId) {
    return { ok: false, error: "Loan has no named borrower." };
  }

  const turn = await getCurrentTurn(db);
  const lockKey = `loan-early-repay:${loanId.toHexString()}:${turn}:${commandId}`;
  let loan = initialLoan;
  if (loan.constructionCollateral) {
    const owned = await acquireConstructionLoanLock(db, loan, lockKey);
    if (!owned) {
      return {
        ok: false,
        error: "This construction loan has a settlement in flight. Try again shortly.",
      };
    }
    loan = owned;
  }

  const releaseLock = async () => {
    if (loan.constructionCollateral) {
      await releaseConstructionLoanLock(db, loan, lockKey);
    }
  };

  try {
    let borrowerAvailable = 0;
    let borrowerName = "Borrower";
    if (loan.borrowerType === "character") {
      const ch = await charactersCollection(db).findOne(
        { _id: loan.borrowerId },
        { projection: { name: 1, [`currencyBalances.personal.${loan.currency}`]: 1 } }
      );
      if (!ch) return { ok: false, error: "Borrower character not found" };
      borrowerAvailable = Math.max(0, ch.currencyBalances?.personal?.[loan.currency] ?? 0);
      borrowerName = ch.name ?? "Borrower";
    } else if (loan.borrowerType === "corporation") {
      const corp = await corporationsCollection(db).findOne(
        { _id: loan.borrowerId },
        { projection: { name: 1, liquidCapital: 1, liquidCurrencyCode: 1, countryId: 1 } }
      );
      if (!corp) return { ok: false, error: "Borrower corporation not found" };
      const corpCurrency = resolveCorpLiquidCurrencyCode(corp);
      if (corpCurrency && corpCurrency !== loan.currency) {
        return {
          ok: false,
          error: `Corporation treasury currency ${corpCurrency} does not match loan currency ${loan.currency}.`,
        };
      }
      borrowerAvailable = Math.max(0, corp.liquidCapital ?? 0);
      borrowerName = corp.name ?? "Borrower";
    } else {
      return { ok: false, error: "Only named personal or corporate loans can be repaid early." };
    }

    const { target, bankName, trackInsuranceRecovery } = await resolveCreditTarget(db, loan);
    const evaluated = decideNamedLoanRepayment({
      loan,
      amount,
      borrowerAvailable,
      turn,
      creditTarget: target,
      trackInsuranceRecovery,
      commandId,
    });
    if (!evaluated.allowed) {
      return { ok: false, error: evaluated.message };
    }

    const { decision, transition } = evaluated;
    const settled = await settleTransition(db, transition);
    if (settled.status === "rejected" || settled.status === "partial" || settled.error) {
      return {
        ok: false,
        error: settled.error ?? "Balance moved while repayment was in flight. Please retry.",
      };
    }

    if (settled.status === "applied" && decision.payment > 0) {
      await emitTx(db, {
        type: "bank_loan_repayment",
        turn,
        createdAt: new Date(),
        subjectType: loan.borrowerType === "character" ? "character" : "corporation",
        subjectId: loan.borrowerId,
        subjectName: borrowerName,
        amount: -decision.payment,
        currencyCode: loan.currency as CurrencyCode,
        counterpartyType: "corporation",
        counterpartyId: loan.bankCorporationId,
        counterpartyName: bankName,
        meta: {
          loanId: loan._id.toString(),
          settlementId: transition.key,
          earlyRepayment: true,
          interestPaid: decision.interestPaid,
          principalPaid: decision.principalPaid,
        },
      });
      emitBankingAuditEvent(
        {
          ...transition.event,
          turn,
          outcome: "ok",
          currency: loan.currency,
          bankId: loan.bankCorporationId.toString(),
          settlementId: transition.key,
        },
        db
      );
    }

    const updatedLoan: BankLoan = {
      ...loan,
      outstanding: decision.nextOutstanding,
      status: decision.status,
      arrearsTurns: decision.arrearsTurns,
      ...(decision.nextUnpaidInterest > 0 || (loan.unpaidInterest ?? 0) > 0
        ? { unpaidInterest: decision.nextUnpaidInterest }
        : {}),
    };

    return {
      ok: true,
      loan: updatedLoan,
      payment: decision.payment,
      interestPaid: decision.interestPaid,
      principalPaid: decision.principalPaid,
      remainingOutstanding: decision.nextOutstanding,
    };
  } finally {
    await releaseLock();
  }
}

/**
 * Cancel a borrower's own pending loan request before the bank approves it.
 * No money moves; construction collateral pledges (if any) are released cleanly.
 */
export async function cancelPendingLoan(
  db: Db,
  loanId: ObjectId
): Promise<CancelPendingLoanResult> {
  const loan = await bankLoansCollection(db).findOne({ _id: loanId });
  if (!loan) return { ok: false, error: "Loan request not found." };
  if (loan.status !== "pending") {
    return { ok: false, error: "Only pending loan requests can be cancelled." };
  }

  if (loan.constructionCollateral) {
    const res = await rejectConstructionFinance(
      db,
      loan.bankCorporationId,
      loanId,
      true,
      "Cancelled by borrower"
    );
    if (!res.ok) return { ok: false, error: res.error };
    const updated = await bankLoansCollection(db).findOne({ _id: loanId });
    return updated
      ? { ok: true, loan: updated }
      : { ok: false, error: "Loan request disappeared." };
  }

  const turn = await getCurrentTurn(db);
  const res = await bankLoansCollection(db).updateOne(
    { _id: loanId, status: "pending" },
    {
      $set: {
        status: "rejected",
        decisionTurn: turn,
        rejectedReason: "Cancelled by borrower",
      },
    }
  );
  if (res.matchedCount !== 1) {
    return { ok: false, error: "Loan request is no longer pending." };
  }

  emitBankingAuditEvent(
    {
      kind: "loan.rejected",
      command: "bank.loan.cancel",
      turn,
      outcome: "ok",
      currency: loan.currency,
      amount: loan.principal,
      bankId: loan.bankCorporationId.toString(),
      subjectType: "loan",
      subjectId: loanId.toString(),
      statusBefore: "pending",
      statusAfter: "rejected",
      meta: { cancelledByBorrower: true },
    },
    db
  );

  return {
    ok: true,
    loan: {
      ...loan,
      status: "rejected",
      decisionTurn: turn,
      rejectedReason: "Cancelled by borrower",
    },
  };
}
