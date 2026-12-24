/**
 * Server actions for loan recourse: CEO handling of arrears/defaulted loans
 * (`restructure`, `write_off`, `forgive`) and clearing cross-bank default
 * penalties once a borrower has no remaining defaulted loans.
 */
import type { Db, ObjectId } from "mongodb";
import type { BankLoan } from "@/lib/db/types/bank";
import { getCurrentTurn } from "@/lib/currentTurn";
import { decideLoanAction, type LoanAction } from "@/lib/banking/rules/loanRecourse";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";

export type PerformLoanActionResult =
  { ok: true; loan: BankLoan; status: BankLoan["status"] } | { ok: false; error: string };

/**
 * Unset `loanDefaultCreditPenaltyUntilTurn` on a borrower once none of their
 * loans remain in `defaulted` status. Safe to call after repayment, forgive,
 * or restructure of a defaulted loan.
 */
export async function clearLoanDefaultPenaltyIfSettled(
  db: Db,
  borrowerType: BankLoan["borrowerType"],
  borrowerId: ObjectId | undefined
): Promise<boolean> {
  if (!borrowerId || (borrowerType !== "character" && borrowerType !== "corporation")) {
    return false;
  }
  const remaining = await bankLoansCollection(db).countDocuments({
    borrowerType,
    borrowerId,
    status: "defaulted",
  });
  if (remaining > 0) return false;
  const col = borrowerType === "character" ? charactersCollection(db) : corporationsCollection(db);
  await col.updateOne({ _id: borrowerId }, { $unset: { loanDefaultCreditPenaltyUntilTurn: "" } });
  return true;
}

/**
 * Check whether a borrower currently has an active loan-default credit penalty.
 */
export async function getActiveLoanDefaultPenaltyUntil(
  db: Db,
  borrowerType: "character" | "corporation",
  borrowerId: ObjectId,
  currentTurn: number
): Promise<number | null> {
  const col = borrowerType === "character" ? charactersCollection(db) : corporationsCollection(db);
  const doc = await col.findOne(
    { _id: borrowerId },
    { projection: { loanDefaultCreditPenaltyUntilTurn: 1 } }
  );
  const until = (doc as { loanDefaultCreditPenaltyUntilTurn?: number } | null)
    ?.loanDefaultCreditPenaltyUntilTurn;
  return typeof until === "number" && Number.isFinite(until) && until > currentTurn ? until : null;
}

export async function performLoanAction(
  db: Db,
  bankCorporationId: ObjectId,
  loanId: ObjectId,
  action: LoanAction
): Promise<PerformLoanActionResult> {
  const loan = await bankLoansCollection(db).findOne({ _id: loanId, bankCorporationId });
  if (!loan) return { ok: false, error: "Loan not found" };
  if (loan.sbaLine) {
    return { ok: false, error: "Manage the SBA line from company credit." };
  }

  const turn = await getCurrentTurn(db);
  const decision = decideLoanAction(loan, action, turn);
  if (!decision.ok) return decision;

  const updated = await bankLoansCollection(db).findOneAndUpdate(
    { _id: loanId, bankCorporationId, status: loan.status },
    { $set: decision.set },
    { returnDocument: "after" }
  );
  if (!updated) {
    return { ok: false, error: "Loan status changed before action could apply." };
  }

  if (decision.totalLoansDelta !== 0) {
    await corporationsCollection(db).updateOne(
      {
        _id: bankCorporationId,
        "bankCharter.status": "active",
        ...(loan.charteredTurn === undefined
          ? {}
          : { "bankCharter.charteredTurn": loan.charteredTurn }),
      },
      { $inc: { "bankCharter.totalLoans": decision.totalLoansDelta } }
    );
  }

  if (decision.checkPenaltyClear && loan.borrowerId) {
    await clearLoanDefaultPenaltyIfSettled(db, loan.borrowerType, loan.borrowerId);
  }

  emitBankingAuditEvent(
    {
      kind: action === "write_off" ? "loan.defaulted" : "loan.paid",
      command: `bank.loan.${action}`,
      turn,
      outcome: "ok",
      currency: loan.currency,
      bankId: bankCorporationId.toString(),
      subjectType: "loan",
      subjectId: loanId.toHexString(),
      statusBefore: loan.status,
      statusAfter: decision.nextStatus,
      amount: loan.outstanding,
      meta: { action, borrowerType: loan.borrowerType },
    },
    db
  );

  return { ok: true, loan: updated, status: decision.nextStatus };
}
