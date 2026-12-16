import {
  ObjectId,
  type AnyBulkWriteOperation,
  type Db,
  type Filter,
  type UpdateFilter,
} from "mongodb";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { checkBalancedTransfer } from "./rules/invariants";
import { validEquityCustodyMutation } from "./rules/equityCustody";
import { representedCashDelta } from "./rules/representedCashDelta";
import { legStamp, SETTLED_KEYS_CAP } from "@/lib/banking/moneyMove";
import { projectionStamp } from "@/lib/banking/settlementJournal";
import { forgetSettlementTarget } from "./settlementReadSnapshot";
import {
  BankStageBatchGuardMiss,
  insertBankStageAliases,
  requireFreshBankStageKeys,
} from "./npcBulkLoanService";
import type { BankingTransition } from "./rules/boundary";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { actionAuditLogCollection } from "@/lib/db/repositories/actionAuditLog";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";

const financeTargets = new Set([
  "bonds",
  "bondMarketPools",
  "federalBudget",
  "resetNationalTreasuries",
  "equityMarketPools",
  "corporations",
  "indexFunds",
]);
const financeRecords = new Set([
  "financialTxLog",
  "ledgerEntries",
  "actionAuditLog",
  "indexFundTransactions",
  "shareTradeHistory",
]);
const clearTarget = {
  pendingMoneyMoveReceipt: { $exists: false },
  pendingSettlementProjection: { $exists: false },
};

type Target = {
  _id: ObjectId | string;
  settledKeys?: string[];
  moneyMoveRevision?: number;
  settlementProjectionRevision?: number;
  pendingMoneyMoveReceipt?: unknown;
  pendingSettlementProjection?: unknown;
  updatedAt?: Date;
};
type TargetWrite = AnyBulkWriteOperation<Target>;
const isIdentity = (id: unknown): id is Target["_id"] =>
  typeof id === "string" || id instanceof ObjectId;
const stamps = (key: string) => ({ settledKeys: { $each: [key], $slice: -SETTLED_KEYS_CAP } });

function waveTargetCollection(tx: Db, collection: string) {
  switch (collection) {
    case "bonds":
      return bondsCollection<Target>(tx);
    case "bondMarketPools":
      return bondMarketPoolsCollection<Target>(tx);
    case "federalBudget":
      return federalBudgetCollection<Target>(tx);
    case "resetNationalTreasuries":
      return resetNationalTreasuriesCollection<Target>(tx);
    case "equityMarketPools":
      return equityMarketPoolsCollection<Target>(tx);
    case "corporations":
      return corporationsCollection<Target>(tx);
    case "indexFunds":
      return indexFundsCollection<Target>(tx);
    case "financialTxLog":
      return financialTxLogCollection<Target>(tx);
    case "ledgerEntries":
      return ledgerEntriesCollection<Target>(tx);
    case "actionAuditLog":
      return actionAuditLogCollection<Target>(tx);
    case "indexFundTransactions":
      return indexFundTransactionsCollection<Target>(tx);
    case "shareTradeHistory":
      return shareTradeHistoryCollection<Target>(tx);
    default:
      throw new BankStageBatchGuardMiss();
  }
}

async function publishTargets(tx: Db, collection: string, rows: TargetWrite[]) {
  const saved = await waveTargetCollection(tx, collection).bulkWrite(rows, { ordered: true });
  if (saved.matchedCount + saved.insertedCount !== rows.length) throw new BankStageBatchGuardMiss();
}

/** Publish clean placements or purchases and their original receipts atomically. */
export async function publishFreshFinanceWave(
  db: Db,
  members: readonly BankingTransition[],
  before?: (tx: Db) => Promise<void>
): Promise<boolean> {
  if (
    members.length < 2 ||
    boundSession(db) ||
    typeof db.client?.startSession !== "function" ||
    new Set(members.map(({ key }) => key)).size !== members.length
  )
    return false;
  const ops = new Map<string, TargetWrite[]>();
  const targets: { collection: string; id: Target["_id"] }[] = [];
  const add = (collection: string, operation: TargetWrite) => {
    const rows = ops.get(collection) ?? [];
    rows.push(operation);
    ops.set(collection, rows);
  };
  const now = new Date();
  for (const member of members) {
    if (checkBalancedTransfer(member.legs).length) return false;
    for (const [index, leg] of member.legs.entries()) {
      if (leg.kind === "mint" || leg.kind === "burn") continue;
      const { collection, filter, path } = leg;
      if (!collection || !financeTargets.has(collection) || !isIdentity(filter?._id)) return false;
      const asset = leg.kind === "asset";
      if (asset ? !validEquityCustodyMutation(leg) : !path || !(leg.amount > 0)) return false;
      const delta = leg.kind === "debit" ? -leg.amount : leg.amount;
      const cashGuards = asset
        ? []
        : [
            representedCashDelta(path!, delta),
            ...(leg.kind === "debit" ? [{ [path!]: { $gte: leg.amount } }] : []),
          ];
      add(collection, {
        updateOne: {
          filter: { $and: [filter!, clearTarget, ...cashGuards] } as Filter<Target>,
          update: {
            $inc: {
              ...leg.inc,
              ...(!asset ? { [path!]: delta } : {}),
              moneyMoveRevision: 1,
            } as UpdateFilter<Target>["$inc"],
            $set: { updatedAt: now, ...leg.set } as UpdateFilter<Target>["$set"],
            $push: stamps(legStamp(member.key, index)),
          },
        },
      });
      targets.push({ collection, id: filter._id });
    }
    for (const [index, projection] of member.projections.entries()) {
      const { collection, filter, update, inserts, insert } = projection;
      if (update) {
        if (
          !financeTargets.has(collection) ||
          !isIdentity(filter?._id) ||
          Object.keys(update).some((operator) => operator !== "$inc" && operator !== "$set")
        )
          return false;
        add(collection, {
          updateOne: {
            filter: { $and: [filter!, clearTarget] } as Filter<Target>,
            update: {
              ...(update as UpdateFilter<Target>),
              $inc: {
                ...(update.$inc as Record<string, number> | undefined),
                settlementProjectionRevision: 1,
              } as UpdateFilter<Target>["$inc"],
              $push: stamps(projectionStamp(member.key, index)),
            },
          },
        });
        targets.push({ collection, id: filter._id });
      } else {
        const docs = insert ? [insert] : inserts;
        if (!docs || !financeRecords.has(collection)) return false;
        for (const document of docs) {
          if (!isIdentity(document._id)) return false;
          add(collection, { insertOne: { document: document as Target } });
        }
      }
    }
  }

  try {
    await withSessionDb(db, async (tx) => {
      await requireFreshBankStageKeys(
        tx,
        members.map(({ key }) => key)
      );
      await before?.(tx);
      await Promise.all([...ops].map(([collection, rows]) => publishTargets(tx, collection, rows)));
      await insertBankStageAliases(tx, members[0]!.key, [...members]);
    });
  } catch (error) {
    if (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) return false;
    throw error;
  }

  for (const { collection, id } of targets) {
    forgetSettlementTarget(db, "cash", collection, id);
    forgetSettlementTarget(db, "projection", collection, id);
  }
  return true;
}
