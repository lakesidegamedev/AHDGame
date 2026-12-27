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
import {
  resumeSettlement,
  settleTransition,
  unfinishedSettlementFilter,
} from "@/lib/banking/settlementJournal";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { emitTx } from "@/lib/financialTxLog/emit";
import { findDeadBanksWithLoans, recoveryTargetFor } from "@/lib/banking/deadBankLoans";
import {
  acquireConstructionLoanLock,
  releaseConstructionLoanLock,
} from "@/lib/banking/constructionLoanLock";
import { rejectConstructionFinance } from "@/lib/banking/constructionFinance";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { afterCommit } from "@/lib/db/sessionDb";
import type { LoanServiceTarget } from "@/lib/banking/rules/loanServicing";
import { isRepayableLoanStatus } from "@/lib/banking/rules/loanRecourse";
import { clearLoanDefaultPenaltyIfSettled } from "@/lib/banking/loanRecourseActions";

const REPAYMENT_LOCK_TTL_MS = 60_000;

export type RepayLoanResult =
  | {
      ok: true;
      loan: BankLoan;
      payment: number;
      interestPaid: number;
      principalPaid: number;
      remainingOutstanding: number;
    }
  | { ok: false; error: string; conflict?: boolean };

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

async function acquireLoanRepaymentLock(
  db: Db,
  initialLoan: BankLoan,
  lockKey: string
): Promise<{ ok: true; loan: BankLoan } | { ok: false; error: string; conflict?: boolean }> {
  if (initialLoan.constructionCollateral) {
    const owned = await acquireConstructionLoanLock(db, initialLoan, lockKey);
    if (!owned) {
      return {
        ok: false,
        conflict: true,
        error: "This loan has a settlement in flight. Try again shortly.",
      };
    }
    if (!isRepayableLoanStatus(owned.status)) {
      await releaseConstructionLoanLock(db, owned, lockKey);
      return { ok: false, error: "Only active or defaulted loans can be repaid." };
    }
    return { ok: true, loan: owned };
  }

  const loans = bankLoansCollection(db);
  const acquire = () =>
    loans.findOneAndUpdate(
      {
        _id: initialLoan._id,
        status: { $in: ["current", "arrears", "defaulted"] },
        $or: [
          { constructionSettlementOwner: { $exists: false } },
          { constructionSettlementOwner: lockKey },
        ],
      },
      {
        $set: {
          constructionSettlementOwner: lockKey,
          repaymentLockAt: new Date(),
        },
      },
      { returnDocument: "after" }
    );

  const owned = await acquire();
  if (owned) return { ok: true, loan: owned };

  const current = await loans.findOne({ _id: initialLoan._id });
  if (!current) return { ok: false, error: "Loan not found" };
  if (!isRepayableLoanStatus(current.status)) {
    return { ok: false, error: "Only active or defaulted loans can be repaid." };
  }

  const previous = current.constructionSettlementOwner;
  const expired =
    current.repaymentLockAt instanceof Date &&
    Date.now() - current.repaymentLockAt.getTime() >= REPAYMENT_LOCK_TTL_MS;
  if (
    previous &&
    previous.startsWith(`loan-early-repay:${initialLoan._id.toHexString()}:`) &&
    expired
  ) {
    const record = await bankMoneyMovesCollection<{ _id: string }>(db).findOne(
      { _id: previous },
      { projection: { _id: 1 } }
    );
    if (!record) {
      await loans.updateOne(
        {
          _id: initialLoan._id,
          constructionSettlementOwner: previous,
          repaymentLockAt: current.repaymentLockAt,
        },
        { $unset: { constructionSettlementOwner: "", repaymentLockAt: "" } }
      );
      const retried = await acquire();
      if (retried) return { ok: true, loan: retried };
    } else {
      const recovered = await resumeSettlement(db, previous);
      const complete = !recovered.error && ["applied", "replayed"].includes(recovered.status);
      const unfunded =
        recovered.status === "rejected" &&
        recovered.appliedLegs.length === 0 &&
        recovered.appliedProjections.length === 0;
      if (complete || unfunded) {
        await loans.updateOne(
          { _id: initialLoan._id, constructionSettlementOwner: previous },
          { $unset: { constructionSettlementOwner: "", repaymentLockAt: "" } }
        );
        const retried = await acquire();
        if (retried) return { ok: true, loan: retried };
        const refreshed = await loans.findOne({ _id: initialLoan._id });
        if (refreshed && !isRepayableLoanStatus(refreshed.status)) {
          return { ok: false, error: "Only active or defaulted loans can be repaid." };
        }
      }
    }
  }

  return {
    ok: false,
    conflict: true,
    error: "A repayment is already in progress on this loan. Try again shortly.",
  };
}

async function releaseLoanRepaymentLock(db: Db, loan: BankLoan, lockKey: string): Promise<void> {
  if (loan.constructionCollateral) {
    await releaseConstructionLoanLock(db, loan, lockKey);
    return;
  }
  await bankLoansCollection(db).updateOne(
    { _id: loan._id, constructionSettlementOwner: lockKey },
    { $unset: { constructionSettlementOwner: "", repaymentLockAt: "" } }
  );
}

/**
 * Voluntarily pay down or pay off an active named loan (`current` or `arrears`).
 * Authorization must be verified by the calling route before invoking this shell.
 */
export async function repayNamedLoan(
  db: Db,
  loanId: ObjectId,
  amount: number | "payOff",
  commandId: string = new ObjectId().toHexString()
): Promise<RepayLoanResult> {
  const initialLoan = await bankLoansCollection(db).findOne({ _id: loanId });
  if (initialLoan?.sbaLine) return { ok: false, error: "Manage the SBA line from company credit." };
  if (!initialLoan) return { ok: false, error: "Loan not found" };
  if (!isRepayableLoanStatus(initialLoan.status)) {
    return { ok: false, error: "Only active or defaulted loans can be repaid." };
  }
  if (!initialLoan.borrowerId) {
    return { ok: false, error: "Loan has no named borrower." };
  }

  // An interrupted instalment can still own the loan after its turn releases the fence.
  if (!initialLoan.constructionCollateral) {
    const unfinished = await bankMoneyMovesCollection(db).findOne(
      {
        ...unfinishedSettlementFilter(),
        kind: { $in: ["loan_service", "loan_service_batch"] },
        projections: {
          $elemMatch: {
            collection: "bankLoans",
            applied: { $ne: true },
            $or: [
              { "projection.filter._id": loanId },
              { "projection.filter._id": { $eq: oid(loanId.toHexString()) } },
            ],
          },
        },
      },
      { projection: { _id: 1 } }
    );
    if (unfinished)
      return {
        ok: false,
        conflict: true,
        error: "This loan has a scheduled instalment in flight. Try again shortly.",
      };
  }

  const turn = await getCurrentTurn(db);
  const lockKey = `loan-early-repay:${loanId.toHexString()}:${turn}:${commandId}`;
  const locked = await acquireLoanRepaymentLock(db, initialLoan, lockKey);
  if (!locked.ok) return locked;
  const loan = locked.loan;
  if (!loan.borrowerId) {
    await releaseLoanRepaymentLock(db, loan, lockKey);
    return { ok: false, error: "Loan has no named borrower." };
  }

  let keepLockForRecovery = false;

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

    const effectiveAmount =
      amount === "payOff"
        ? Math.max(0, loan.outstanding) + Math.max(0, loan.unpaidInterest ?? 0)
        : amount;

    const { target, bankName, trackInsuranceRecovery } = await resolveCreditTarget(db, loan);
    const evaluated = decideNamedLoanRepayment({
      loan,
      amount: effectiveAmount,
      borrowerAvailable,
      turn,
      creditTarget: target,
      trackInsuranceRecovery,
      commandId,
      lockOwner: lockKey,
    });
    if (!evaluated.allowed) {
      return { ok: false, error: evaluated.message };
    }

    const { decision, transition } = evaluated;
    const settled = await settleTransition(db, transition);
    if (
      settled.status === "partial" ||
      (settled.status === "rejected" &&
        (settled.appliedLegs.length > 0 || settled.appliedProjections.length > 0))
    ) {
      keepLockForRecovery = true;
    }
    if (settled.status === "rejected" || settled.status === "partial" || settled.error) {
      return {
        ok: false,
        conflict: settled.status === "partial",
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
      await afterCommit(db, () =>
        emitBankingAuditEvent({
          ...transition.event,
          turn,
          outcome: "ok",
          currency: loan.currency,
          bankId: loan.bankCorporationId.toString(),
          settlementId: transition.key,
        })
      );
    }

    if (loan.status === "defaulted" && decision.status === "repaid" && loan.borrowerId) {
      await clearLoanDefaultPenaltyIfSettled(db, loan.borrowerType, loan.borrowerId);
    }

    const { constructionSettlementOwner: _owner, repaymentLockAt: _lockAt, ...cleanLoan } = loan;
    const updatedLoan: BankLoan = {
      ...cleanLoan,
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
    if (!keepLockForRecovery) {
      await releaseLoanRepaymentLock(db, loan, lockKey);
    }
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
