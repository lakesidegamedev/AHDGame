/**
 * Same-currency Bank Charter Consolidation when two corporations that both
 * operate active banks merge. Delegates to `transferBankCharterToAcquirer`
 * when only the absorbed corporation carries a bank charter.
 */
import type { Db, ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { interbankLoansCollection } from "@/lib/db/repositories/interbankLoans";
import { savingsAccountsCollection } from "@/lib/db/repositories/savingsAccounts";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bankCharterHistoryCollection } from "@/lib/db/repositories/bankCharterHistory";
import {
  bankConsolidationConflict,
  consolidateBankCharterFields,
} from "./rules/bankCharterConsolidation";
import { transferBankCharterToAcquirer, type TransferBankCharterResult } from "./transferCharter";

export type ConsolidateBankCharterResult =
  | (Extract<TransferBankCharterResult, { ok: true }> & {
      consolidated: boolean;
      bondsRekeyed: number;
      selfInterbankCancelled: number;
    })
  | { ok: false; error: string };

/**
 * Transfers or consolidates `target`'s active bank charter into `acquirer`.
 * Cross-currency active charters and unsettled bank escrows are rejected.
 */
export async function consolidateOrTransferBankCharter(
  db: Db,
  targetId: ObjectId,
  acquirerId: ObjectId,
  turn: number,
  now: Date
): Promise<ConsolidateBankCharterResult> {
  if (targetId.equals(acquirerId)) {
    return { ok: false, error: "A corporation cannot consolidate with itself." };
  }
  const corps = corporationsCollection(db);
  const [target, acquirer] = await Promise.all([
    corps.findOne({ _id: targetId }),
    corps.findOne({ _id: acquirerId }),
  ]);
  if (!target || !acquirer) {
    return { ok: false, error: "One of the merging corporations no longer exists." };
  }

  const conflict = bankConsolidationConflict(target, acquirer);
  if (conflict) return { ok: false, error: conflict };

  const targetActive = target.bankCharter?.status === "active";
  const acquirerActive = acquirer.bankCharter?.status === "active";

  if (!targetActive || !acquirerActive) {
    const single = await transferBankCharterToAcquirer(db, targetId, acquirerId, now);
    if (!single.ok) return single;
    return {
      ...single,
      consolidated: false,
      bondsRekeyed: 0,
      selfInterbankCancelled: 0,
    };
  }

  const targetCharter = target.bankCharter!;
  const acquirerCharter = acquirer.bankCharter!;
  const currency: CurrencyCode = acquirerCharter.currency;

  // Cancel bilateral interbank loans between the two merging banks so the
  // combined charter never holds an interbank claim against itself.
  const interbank = interbankLoansCollection(db);
  const bilateral = await interbank
    .find({
      status: "current",
      $or: [
        { lenderCorporationId: targetId, borrowerCorporationId: acquirerId },
        { lenderCorporationId: acquirerId, borrowerCorporationId: targetId },
      ],
    })
    .toArray();
  let bilateralPrincipal = 0;
  for (const loan of bilateral) {
    const owed = Number.isFinite(loan.outstanding) ? loan.outstanding : loan.principal;
    if (Number.isFinite(owed) && owed > 0) {
      bilateralPrincipal += owed;
    }
  }
  if (bilateral.length > 0) {
    await interbank.updateMany(
      { _id: { $in: bilateral.map((l) => l._id) } },
      { $set: { status: "repaid", outstanding: 0, principal: 0 } }
    );
  }

  const mergedCharter = consolidateBankCharterFields(targetCharter, acquirerCharter);
  if (bilateralPrincipal > 0) {
    mergedCharter.interbankDebt = Math.max(
      0,
      (mergedCharter.interbankDebt ?? 0) - bilateralPrincipal
    );
  }

  const updatedAcquirer = await corps.updateOne(
    {
      _id: acquirerId,
      "bankCharter.status": "active",
      "bankCharter.currency": currency,
    },
    { $set: { bankCharter: mergedCharter, updatedAt: now } }
  );
  if (updatedAcquirer.matchedCount !== 1) {
    return { ok: false, error: "The surviving bank charter changed during consolidation." };
  }

  await corps.updateOne(
    { _id: targetId },
    { $unset: { bankCharter: "", bankCharterTransfer: "" }, $set: { updatedAt: now } }
  );

  await bankCharterHistoryCollection(db).insertOne({
    _id: new (await import("mongodb")).ObjectId(),
    corporationId: targetId,
    charter: targetCharter,
    archivedTurn: turn,
    reason: "revoked",
  });

  const targetHex = targetId.toString();
  const acquirerHex = acquirerId.toString();
  const holderPath = `currencyBalances.savingsHolder.${currency}` as const;

  const loans = await bankLoansCollection(db).updateMany(
    { bankCorporationId: targetId },
    { $set: { bankCorporationId: acquirerId, updatedAt: now } }
  );
  const interbankLent = await interbank.updateMany(
    { lenderCorporationId: targetId, status: "current" },
    { $set: { lenderCorporationId: acquirerId } }
  );
  const interbankBorrowed = await interbank.updateMany(
    { borrowerCorporationId: targetId, status: "current" },
    { $set: { borrowerCorporationId: acquirerId } }
  );
  const accounts = await savingsAccountsCollection(db).updateMany(
    { holder: targetHex, status: { $ne: "closed" } },
    { $set: { holder: acquirerHex, updatedAt: now } }
  );
  const pointers = await charactersCollection(db).updateMany(
    { [holderPath]: targetHex },
    { $set: { [holderPath]: acquirerHex, updatedAt: now } }
  );
  const bonds = await bondsCollection(db).updateMany(
    { "holders.bankId": targetId },
    {
      $set: {
        "holders.$[h].bankId": acquirerId,
        "holders.$[h].charteredTurn": mergedCharter.charteredTurn,
        updatedAt: now,
      },
    },
    { arrayFilters: [{ "h.bankId": targetId }] }
  );

  return {
    ok: true,
    transferred: true,
    consolidated: true,
    currency,
    loansRekeyed: loans.modifiedCount ?? 0,
    interbankSidesRekeyed:
      (interbankLent.modifiedCount ?? 0) + (interbankBorrowed.modifiedCount ?? 0),
    savingsAccountsRekeyed: accounts.modifiedCount ?? 0,
    depositorPointersRekeyed: pointers.modifiedCount ?? 0,
    bondsRekeyed: bonds.modifiedCount ?? 0,
    selfInterbankCancelled: bilateral.length,
  };
}
