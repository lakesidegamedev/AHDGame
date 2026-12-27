/**
 * Server actions for loan recourse: CEO handling of arrears/defaulted loans
 * (`restructure`, `write_off`, `forgive`) and clearing cross-bank default
 * penalties once a borrower has no remaining defaulted loans.
 */
import type { Db, ObjectId } from "mongodb";
import type { BankLoan } from "@/lib/db/types/bank";
import { getCurrentTurn } from "@/lib/currentTurn";
import { decideLoanAction, type LoanAction } from "@/lib/banking/rules/loanRecourse";
import { bankEquity, capitalRetainedOnDistribution } from "@/lib/banking/rules/balanceSheet";
import { unfinishedSettlementFilter } from "@/lib/banking/settlementJournal";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import type { Corporation } from "@/lib/db/types/corporation";

export interface LoanActionCaller {
  userId?: string | ObjectId | null;
  activeCharacterId?: string | ObjectId | null;
}

const OWNERSHIP_PROJECTION = {
  _id: 1,
  userId: 1,
  ceoId: 1,
  ceoType: 1,
  ceoVacant: 1,
  countryOwnerId: 1,
  subsidiaryFormalizedAtTurn: 1,
  shareholders: 1,
  totalShares: 1,
  superShareMultiplier: 1,
  publicFloat: 1,
  pendingShareIssuance: 1,
  pendingIpoShares: 1,
} as const;

function idHexOf(id: string | ObjectId | null | undefined): string | null {
  if (!id) return null;
  return typeof id === "string" ? id : id.toHexString();
}

async function loadCorporationOwnership(db: Db, id: ObjectId): Promise<Corporation | null> {
  return corporationsCollection(db).findOne({ _id: id }, { projection: OWNERSHIP_PROJECTION });
}

async function collectControllingAncestors(
  db: Db,
  startCorp: Corporation
): Promise<{ corpIds: Set<string>; userIds: Set<string>; ceoIds: Set<string> }> {
  const corpIds = new Set<string>();
  const userIds = new Set<string>();
  const ceoIds = new Set<string>();
  let current: Corporation | null = startCorp;

  for (let depth = 0; depth < 8 && current; depth += 1) {
    const corpHex = current._id.toHexString();
    if (corpIds.has(corpHex)) break;
    corpIds.add(corpHex);
    if (current.userId) userIds.add(current.userId.toHexString());
    if (current.ceoId) ceoIds.add(current.ceoId.toHexString());

    const parentRef = await resolveControllingCorporateParent(db, current);
    if (!parentRef) break;
    const parentHex = parentRef.corporationId.toHexString();
    if (corpIds.has(parentHex)) break;
    current = await loadCorporationOwnership(db, parentRef.corporationId);
  }

  return { corpIds, userIds, ceoIds };
}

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
  action: LoanAction,
  caller?: LoanActionCaller
): Promise<PerformLoanActionResult> {
  const [bankCorp, loan] = await Promise.all([
    corporationsCollection(db).findOne(
      { _id: bankCorporationId },
      {
        projection: {
          ...OWNERSHIP_PROJECTION,
          bankCharter: 1,
        },
      }
    ),
    bankLoansCollection(db).findOne({ _id: loanId, bankCorporationId }),
  ]);
  if (!bankCorp || !bankCorp.bankCharter || bankCorp.bankCharter.status !== "active") {
    return { ok: false, error: "An active bank charter is required for loan recourse actions." };
  }
  const charter = bankCorp.bankCharter;
  if (!loan) return { ok: false, error: "Loan not found" };
  if (loan.sbaLine) {
    return { ok: false, error: "Manage the SBA line from company credit." };
  }
  if (loan.charteredTurn !== undefined && charter.charteredTurn !== loan.charteredTurn) {
    return {
      ok: false,
      error: "This loan belongs to a prior bank charter and cannot be modified.",
    };
  }
  if (loan.constructionCollateral) {
    return {
      ok: false,
      error:
        "Construction-collateralized loans must settle through construction repayment or foreclosure.",
    };
  }
  const settlementLock = await bankLoansCollection(db).findOne(
    { _id: loanId, ...unfinishedSettlementFilter() },
    { projection: { _id: 1 } }
  );
  if (settlementLock || loan.constructionSettlementOwner) {
    return { ok: false, error: "Loan has an active settlement in progress. Try again shortly." };
  }

  const turn = await getCurrentTurn(db);
  const decision = decideLoanAction(loan, action, turn);
  if (!decision.ok) return decision;

  if (action === "forgive" && loan.borrowerId) {
    const bankAncestors = await collectControllingAncestors(db, bankCorp);
    const callerUserHex = idHexOf(caller?.userId);
    const callerCharHex = idHexOf(caller?.activeCharacterId);

    if (loan.borrowerType === "character") {
      const borrowerChar = await charactersCollection(db).findOne(
        { _id: loan.borrowerId },
        { projection: { _id: 1, userId: 1 } }
      );
      const borrowerUserHex = borrowerChar?.userId?.toHexString() ?? null;
      const borrowerCharHex = loan.borrowerId.toHexString();
      const sameOwnerUser =
        borrowerUserHex !== null &&
        (bankAncestors.userIds.has(borrowerUserHex) || borrowerUserHex === callerUserHex);
      const sameCeo =
        bankAncestors.ceoIds.has(borrowerCharHex) || borrowerCharHex === callerCharHex;
      if (sameOwnerUser || sameCeo) {
        return {
          ok: false,
          error: "Banks cannot forgive loans owed by their own CEO or owning account.",
        };
      }
    } else if (loan.borrowerType === "corporation") {
      const borrowerCorp = await corporationsCollection(db).findOne(
        { _id: loan.borrowerId },
        { projection: OWNERSHIP_PROJECTION }
      );
      const borrowerAncestors = borrowerCorp
        ? await collectControllingAncestors(db, borrowerCorp)
        : null;
      const sharedCorp =
        borrowerAncestors !== null &&
        [...borrowerAncestors.corpIds].some((id) => bankAncestors.corpIds.has(id));
      const sharedUser =
        borrowerAncestors !== null &&
        ([...borrowerAncestors.userIds].some((id) => bankAncestors.userIds.has(id)) ||
          (callerUserHex !== null && borrowerAncestors.userIds.has(callerUserHex)));
      const sharedCeo =
        borrowerAncestors !== null &&
        ([...borrowerAncestors.ceoIds].some((id) => bankAncestors.ceoIds.has(id)) ||
          (callerCharHex !== null && borrowerAncestors.ceoIds.has(callerCharHex)));
      if (sharedCorp || sharedUser || sharedCeo) {
        return {
          ok: false,
          error:
            "Banks cannot forgive loans owed by affiliated or commonly controlled corporations.",
        };
      }
    }
  }

  if (decision.totalLoansDelta < 0) {
    const nextLoans = Math.max(0, (charter.totalLoans ?? 0) + decision.totalLoansDelta);
    const projectedCharter = { ...charter, totalLoans: nextLoans };
    const equityAfter = bankEquity(projectedCharter);
    const retainedFloor = capitalRetainedOnDistribution(nextLoans);
    if (action === "forgive" && equityAfter < retainedFloor) {
      return {
        ok: false,
        error: "Forgiving this loan would drop the bank below its required capital floor.",
      };
    }
  }

  const loanFilter: Record<string, unknown> = {
    _id: loanId,
    bankCorporationId,
    status: loan.status,
    outstanding: loan.outstanding,
    constructionSettlementOwner: { $exists: false },
  };
  if (loan.unpaidInterest === undefined) {
    loanFilter.unpaidInterest = { $exists: false };
  } else {
    loanFilter.unpaidInterest = loan.unpaidInterest;
  }

  const updated = await bankLoansCollection(db).findOneAndUpdate(
    loanFilter,
    { $set: decision.set },
    { returnDocument: "after" }
  );
  if (!updated) {
    return { ok: false, error: "Loan status changed before action could apply." };
  }

  if (decision.totalLoansDelta !== 0) {
    const charterUpdate = await corporationsCollection(db).updateOne(
      {
        _id: bankCorporationId,
        "bankCharter.status": "active",
        ...(loan.charteredTurn === undefined
          ? {}
          : { "bankCharter.charteredTurn": loan.charteredTurn }),
      },
      { $inc: { "bankCharter.totalLoans": decision.totalLoansDelta } }
    );
    if (charterUpdate.matchedCount !== 1) {
      throw new Error("Bank charter changed while applying loan recourse action.");
    }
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
