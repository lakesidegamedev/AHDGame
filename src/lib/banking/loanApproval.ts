/**
 * Bank CEOs approve or reject queued loans. acceptLoan rechecks the bank and
 * borrower before funding the loan, and starts its repayment term at approval;
 * rejectLoan leaves the bank's and borrower's cash unchanged.
 */
import type { Db, ObjectId } from "mongodb";
import { quoteLoanOrigination } from "@/lib/banking/rules/loanFees";
import type { BankLoan } from "@/lib/db/types/bank";
import { loadBorrowerSnapshot } from "@/lib/banking/lending";
import { loadBankingSnapshot } from "@/lib/banking/snapshot";
import { decideBankCommand } from "@/lib/banking/rules/decide";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { emitTx } from "@/lib/financialTxLog/emit";
import { isNamedLendingCharter } from "@/lib/banking/charterKinds";
import { getCurrentTurn } from "@/lib/currentTurn";
import { getActiveLoanDefaultPenaltyUntil } from "@/lib/banking/loanRecourseActions";
import { sendSystemMail } from "@/lib/mail/systemMail";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { approveConstructionFinance, rejectConstructionFinance } from "./constructionFinance";
import { loadBankingPolicy } from "./policy";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

export type LoanDecisionResult = { ok: true; loan: BankLoan } | { ok: false; error: string };

/**
 * Toggle a bank's opt-in loan-approval mode. When enabled, new named loans land
 * `pending` for CEO decision instead of auto-granting. Existing pending loans
 * are unaffected either way.
 */
export async function setLoanApprovalRequired(
  db: Db,
  bankCorporationId: ObjectId,
  requireApproval: boolean
): Promise<{ ok: true; requireApproval: boolean } | { ok: false; error: string }> {
  const res = await corporationsCollection(db).updateOne(
    { _id: bankCorporationId, "bankCharter.status": "active" },
    { $set: { "bankCharter.requireApproval": requireApproval, updatedAt: new Date() } }
  );
  if (res.matchedCount !== 1) return { ok: false, error: "No active bank charter" };
  return { ok: true, requireApproval };
}

/**
 * Resolve a mail target for a loan borrower. Characters receive mail directly;
 * corporations can't hold mail, so the corp's owning user's character is used.
 * Returns null when no character can be resolved (mail is then skipped).
 */
async function resolveBorrowerMailTarget(
  db: Db,
  loan: Pick<BankLoan, "borrowerType" | "borrowerId">
): Promise<{
  toCharacterId: ObjectId;
  toCharacterName: string;
  toCharacterSequentialId: number;
  toUserId: ObjectId;
} | null> {
  if (!loan.borrowerId) return null;
  const proj = { projection: { _id: 1, userId: 1, name: 1, sequentialId: 1 } } as const;
  if (loan.borrowerType === "character") {
    const c = await charactersCollection(db).findOne({ _id: loan.borrowerId }, proj);
    if (!c?.userId) return null;
    return {
      toCharacterId: c._id,
      toCharacterName: c.name ?? "Borrower",
      toCharacterSequentialId: c.sequentialId ?? 0,
      toUserId: c.userId,
    };
  }
  const corp = await corporationsCollection(db).findOne(
    { _id: loan.borrowerId },
    { projection: { userId: 1 } }
  );
  if (!corp?.userId) return null;
  const owner = await charactersCollection(db).findOne({ userId: corp.userId }, proj);
  if (!owner?.userId) return null;
  return {
    toCharacterId: owner._id,
    toCharacterName: owner.name ?? "Borrower",
    toCharacterSequentialId: owner.sequentialId ?? 0,
    toUserId: owner.userId,
  };
}

async function notifyBorrower(
  db: Db,
  loan: BankLoan,
  bankName: string,
  subject: string,
  body: string
): Promise<void> {
  const target = await resolveBorrowerMailTarget(db, loan);
  if (!target) return;
  await sendSystemMail(db, { ...target, subject, body, senderName: bankName });
}

/**
 * CEO accepts a pending loan: re-validate against current bank state (the queue
 * may be stale — headroom or blacklist can have moved since the request), then
 * flip `pending` -> `current` and disburse via the shared lending path. The
 * status flip is guarded on `pending` so a double-accept is a no-op.
 */
export async function acceptLoan(
  db: Db,
  bankCorporationId: ObjectId,
  loanId: ObjectId
): Promise<LoanDecisionResult> {
  const result = await acceptLoanInner(db, bankCorporationId, loanId);
  emitBankingAuditEvent(
    {
      kind: "loan.approved",
      command: "bank.loan.approve",
      turn: result.ok ? (result.loan.decisionTurn ?? 0) : await getCurrentTurn(db),
      outcome: result.ok ? "ok" : "rejected",
      ...(result.ok ? {} : { reason: result.error }),
      ...(result.ok ? { currency: result.loan.currency, amount: result.loan.principal } : {}),
      bankId: bankCorporationId.toString(),
      subjectType: "loan",
      subjectId: loanId.toString(),
      statusBefore: "pending",
      ...(result.ok ? { statusAfter: "current" } : {}),
    },
    db
  );
  return result;
}

async function acceptLoanInner(
  db: Db,
  bankCorporationId: ObjectId,
  loanId: ObjectId
): Promise<LoanDecisionResult> {
  const loan = await bankLoansCollection(db).findOne({
    _id: loanId,
    bankCorporationId,
  });
  if (!loan) return { ok: false, error: "Loan not found" };
  if (loan.constructionCollateral) {
    const policy = await loadBankingPolicy(db);
    if (!policy.constructionFinance && loan.status === "pending") {
      // Disable new disbursements while allowing the original claimed cash
      // operation to recover. A noncash request alone authorizes no payment.
      const funding = await bankMoneyMovesCollection<{ _id: string }>(db).findOne(
        { _id: `named_loan_disbursement:${bankCorporationId}:${loanId}` },
        { projection: { _id: 1 } }
      );
      if (!funding) return { ok: false, error: "New construction funding is disabled" };
    }
    const result = await approveConstructionFinance(db, bankCorporationId, loanId, true);
    if (!result.ok) return result;
    const delivered = await bankLoansCollection(db).findOne({ _id: loanId, bankCorporationId });
    return delivered
      ? { ok: true, loan: delivered }
      : { ok: false, error: "Construction loan disappeared" };
  }
  if (loan.status !== "pending") return { ok: false, error: "Loan is not pending" };
  if (!loan.borrowerId) return { ok: false, error: "Loan has no borrower" };

  const loaded = await loadBankingSnapshot(db, bankCorporationId);
  if (!loaded) return { ok: false, error: "Bank corporation not found" };
  const { snapshot, corporation: bankCorp } = loaded;
  const charter = bankCorp.bankCharter;
  if (!isNamedLendingCharter(charter)) {
    return { ok: false, error: "Bank no longer has an active lending charter" };
  }

  if (loan.currency !== snapshot.currency) {
    return { ok: false, error: "Loan currency no longer matches the bank charter" };
  }
  if (loan.borrowerType !== "character" && loan.borrowerType !== "corporation") {
    return { ok: false, error: "Loan has no named borrower" };
  }
  const penaltyUntil = await getActiveLoanDefaultPenaltyUntil(
    db,
    loan.borrowerType,
    loan.borrowerId,
    snapshot.turn
  );
  if (penaltyUntil !== null) {
    return {
      ok: false,
      error: `Borrower has an active loan default penalty until turn ${penaltyUntil}. Settle the defaulted loan before approving new credit.`,
    };
  }
  const borrower = await loadBorrowerSnapshot(
    db,
    charter,
    loan.currency,
    { type: loan.borrowerType, id: loan.borrowerId },
    snapshot.turn,
    { excludeLoanId: loanId, lender: bankCorp }
  );
  if ("error" in borrower) return { ok: false, error: borrower.error };

  if (
    loan.sbaSubsidyRatio &&
    (!borrower.snapshot.sba?.relief ||
      borrower.snapshot.sba.country !== loan.sbaCountry ||
      loan.sbaSubsidyRatio * loan.ratePercent > borrower.snapshot.sba.relief + 1e-8)
  )
    return { ok: false, error: "The SBA terms changed. Please request a fresh quote." };
  const decision = decideBankCommand(
    snapshot,
    {
      type: "disburse_pending_loan",
      loanId: loanId.toHexString(),
      borrower: borrower.snapshot,
      principal: loan.outstanding,
      originationFee: loan.originationFee ?? 0,
      ratePercent: loan.ratePercent,
      termTurns: loan.termTurns,
    },
    { commandId: loanId.toHexString() }
  );
  if (!decision.allowed) return { ok: false, error: decision.message };

  const settled = await settleTransition(db, decision.transition);
  if (settled.status === "rejected" || settled.error) {
    return { ok: false, error: settled.error ?? "Loan is not pending" };
  }
  if (settled.status === "partial") {
    // The status flip is guarded on `pending`, so a loan another decision
    // already moved leaves the projection unmatched. Money that did land is
    // in the journal's repair queue, never silently lost.
    return {
      ok: false,
      error:
        settled.appliedLegs.length === 0
          ? "Loan is not pending"
          : (settled.error ?? "Loan is not pending"),
    };
  }

  const decisionTurn = snapshot.turn;
  const borrowerName =
    loan.borrowerType === "character"
      ? ((
          await charactersCollection(db).findOne(
            { _id: loan.borrowerId },
            { projection: { name: 1 } }
          )
        )?.name ?? "Borrower")
      : ((
          await corporationsCollection(db).findOne(
            { _id: loan.borrowerId },
            { projection: { name: 1 } }
          )
        )?.name ?? "Borrower");

  await emitTx(db, {
    type: "bank_loan_origination",
    turn: decisionTurn,
    createdAt: new Date(),
    ...(loan.borrowerType === "character"
      ? { subjectType: "character" as const, subjectId: loan.borrowerId, subjectName: borrowerName }
      : {
          subjectType: "corporation" as const,
          subjectId: loan.borrowerId,
          subjectName: borrowerName,
        }),
    amount: quoteLoanOrigination(loan.outstanding, loan.currency, loan.originationFee ?? 0)
      .proceeds,
    currencyCode: loan.currency,
    counterpartyType: "corporation",
    counterpartyId: bankCorporationId,
    counterpartyName: bankCorp.name,
    meta: {
      loanId: loan._id.toString(),
      principal: loan.outstanding,
      originationFee: loan.originationFee ?? 0,
      bankCorporationId: bankCorporationId.toString(),
      ratePercent: loan.ratePercent,
      termTurns: loan.termTurns,
      settlementId: decision.transition.key,
      approved: true,
    },
  });

  await notifyBorrower(
    db,
    loan,
    bankCorp.name,
    `Loan approved by ${bankCorp.name}`,
    `Your loan request for ${loan.principal.toLocaleString()} ${loan.currency} has been approved and the funds have been disbursed at ${loan.ratePercent}% over ${loan.termTurns} turns.`
  );

  return {
    ok: true,
    loan: { ...loan, status: "current", originatedTurn: decisionTurn, decisionTurn },
  };
}

/**
 * CEO rejects a pending loan: terminal `rejected`, no money moves. Guarded on
 * `pending` for idempotency. The borrower is notified with the optional reason.
 */
export async function rejectLoan(
  db: Db,
  bankCorporationId: ObjectId,
  loanId: ObjectId,
  reason?: string
): Promise<LoanDecisionResult> {
  const result = await rejectLoanInner(db, bankCorporationId, loanId, reason);
  emitBankingAuditEvent(
    {
      kind: "loan.rejected",
      command: "bank.loan.reject",
      turn: result.ok ? (result.loan.decisionTurn ?? 0) : await getCurrentTurn(db),
      outcome: result.ok ? "ok" : "rejected",
      ...(result.ok ? {} : { reason: result.error }),
      ...(result.ok ? { currency: result.loan.currency, amount: result.loan.principal } : {}),
      bankId: bankCorporationId.toString(),
      subjectType: "loan",
      subjectId: loanId.toString(),
      statusBefore: "pending",
      ...(result.ok ? { statusAfter: "rejected" } : {}),
    },
    db
  );
  return result;
}

async function rejectLoanInner(
  db: Db,
  bankCorporationId: ObjectId,
  loanId: ObjectId,
  reason?: string
): Promise<LoanDecisionResult> {
  const loan = await bankLoansCollection(db).findOne({
    _id: loanId,
    bankCorporationId,
  });
  if (!loan) return { ok: false, error: "Loan not found" };
  if (loan.constructionCollateral) {
    const result = await rejectConstructionFinance(db, bankCorporationId, loanId, true, reason);
    if (!result.ok) return result;
    const declined = await bankLoansCollection(db).findOne({ _id: loanId, bankCorporationId });
    return declined
      ? { ok: true, loan: declined }
      : { ok: false, error: "Construction loan disappeared" };
  }
  if (loan.status !== "pending") return { ok: false, error: "Loan is not pending" };

  const loaded = await loadBankingSnapshot(db, bankCorporationId);
  if (!loaded) return { ok: false, error: "Bank corporation not found" };
  const { snapshot, corporation } = loaded;
  const bankName = corporation.name ?? "The bank";

  const decision = decideBankCommand(
    snapshot,
    { type: "reject_pending_loan", loanId: loanId.toHexString(), reason },
    { commandId: loanId.toHexString() }
  );
  if (!decision.allowed) return { ok: false, error: decision.message };
  const settled = await settleTransition(db, decision.transition);
  if (settled.status !== "applied" && settled.status !== "replayed") {
    return { ok: false, error: "Loan is not pending" };
  }
  if (settled.appliedProjections.length === 0) return { ok: false, error: "Loan is not pending" };

  const decisionTurn = snapshot.turn;
  const trimmed = (reason ?? "").trim().slice(0, 280);
  await notifyBorrower(
    db,
    loan,
    bankName,
    `Loan declined by ${bankName}`,
    `Your loan request for ${loan.principal.toLocaleString()} ${loan.currency} was declined.${
      trimmed ? ` Reason: ${trimmed}` : ""
    }`
  );

  return { ok: true, loan: { ...loan, status: "rejected", decisionTurn } };
}
