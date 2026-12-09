import { stageTurnFinancialLog } from "@/lib/turn/bondTurnLedger";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { actionAuditLogCollection } from "@/lib/db/repositories/actionAuditLog";
import type { Collection } from "mongodb";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { checkBalancedTransfer } from "@/lib/banking/rules/invariants";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";
import { forgetSettlementTarget } from "@/lib/banking/settlementReadSnapshot";
import { isDuplicateKeyError } from "@/lib/api/errors";
import {
  BankStageBatchGuardMiss,
  insertBankStageAliases,
  requireFreshBankStageKeys,
} from "@/lib/banking/npcBulkLoanService";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
/**
 * Queued NPP and holder redemption payouts settled together.
 *
 * Paying each queued redemption through its own durable money move cost about
 * 30 round trips, so a pass could only afford a few hundred claims while NPP
 * rebalancing queued thousands per cycle and the queue grew without bound. A
 * batch pays the same claims, at the same pro-rata amounts and in the same
 * order, through one receipt: one fund debit, one credit per holder, and every
 * member's own receipts.
 *
 * Each member is frozen first with its exact payout (`payoutBatch`), so the
 * journal receipt is the single authority: once it lands, the members close
 * from their frozen values, whether in this pass or in a later recovery.
 */
import { randomUUID } from "node:crypto";
import type { AnyBulkWriteOperation, Db, Document, ObjectId } from "mongodb";
import type { IndexFund, IndexFundRedemptionStatus } from "@/lib/db/types/indexFund";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { MONEY_MOVE_COLLECTION } from "@/lib/banking/moneyMove";
import { resumeSettlement, settleTransition } from "@/lib/banking/settlementJournal";
import type { BankingTransition, TransitionProjection } from "@/lib/banking/rules/boundary";
import { redemptionEntryStatusAfterPayout } from "./fundRedemptionQueue";
import { queuedRedemptionHolderKey, type HolderCreditTarget } from "./queuedPayoutHolders";
import {
  payoutReceiptDocs,
  payoutReceiptIds,
  type QueuedPayoutAuditContext,
} from "./queuedPayoutReceipts";
import type { ClaimedRedemption } from "./queuedPayoutSettlement";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { indexFundRedemptionQueueCollection } from "@/lib/db/repositories/indexFundRedemptionQueue";

/** Members per batch receipt. Bounds the journal record and its receipt writes. */
export const QUEUED_PAYOUT_BATCH_MAX = 1000;

/** Collections a batched payout can credit. Anything else needs reconciliation. */
type BatchCreditCollection = "npps" | "characters" | "imperialCharacters";
const BATCH_CREDIT_COLLECTIONS: ReadonlySet<BatchCreditCollection> = new Set([
  "npps",
  "characters",
  "imperialCharacters",
]);

/** The exact payout a batch member was frozen with. */
export interface PayoutBatchMarker {
  key: string;
  paidAmount: number;
  credit: number;
  units: number;
  remainingUnits: number;
  nav: number;
  priorPaid: number;
  priorStatus: IndexFundRedemptionStatus;
}

export interface PayoutBatchMember {
  entry: ClaimedRedemption;
  claimId: string;
  paidAmount: number;
  /** Amount credited at the holder, in the holder's own currency. */
  credit: number;
  /** Where that credit lands, resolved once by the caller that priced it. */
  creditTarget: HolderCreditTarget;
  units: number;
  remainingUnits: number;
  nav: number;
  holder: Document;
  nppCurrency: CurrencyCode;
}

type MarkedEntry = Pick<
  ClaimedRedemption,
  "_id" | "nppId" | "characterId" | "imperialCharacterId" | "processingTurn"
> & {
  payoutBatch: PayoutBatchMarker;
};

type BatchJournalRecord = {
  _id: string;
  status: string;
  currency?: string;
  compensationKey?: string;
  legs: {
    kind: string;
    amount: number;
    collection?: string;
    filter?: Record<string, unknown>;
    applied?: boolean;
    refusal?: string;
  }[];
  projections?: { projection: TransitionProjection }[];
};

/**
 * A queued payout can join a batch when its units left the fund at request time
 * (so the fund debit carries no unit-supply guard) and its holder is one this
 * batch can credit. Legacy rows that still burn units in the debit stay on the
 * single-claim path, because each one changes the fund's unit supply.
 */
export function isBatchablePayout(entry: ClaimedRedemption): boolean {
  if (entry.unitsBurnedAtRequest !== true) return false;
  if (entry.holderKind === "npp")
    return (
      entry.nppId !== undefined &&
      entry.characterId === undefined &&
      entry.imperialCharacterId === undefined
    );
  if (entry.holderKind === "character")
    return (
      entry.characterId !== undefined &&
      entry.nppId === undefined &&
      entry.imperialCharacterId === undefined
    );
  if (entry.holderKind === "imperial_character")
    return (
      entry.imperialCharacterId !== undefined &&
      entry.nppId === undefined &&
      entry.characterId === undefined
    );
  return false;
}

function landed(result: { status: string; error?: string }) {
  return result.status === "applied" || (result.status === "replayed" && !result.error);
}

/** One balanced receipt: the fund pays the sum, each holder receives its own sum. */
function batchPlan(
  fund: IndexFund,
  members: PayoutBatchMember[],
  key: string,
  turn: number,
  audit: QueuedPayoutAuditContext
): BankingTransition {
  const now = new Date();
  const credits = new Map<
    string,
    { id: ObjectId; collection: string; path: string; amount: number }
  >();
  const fundRows: Record<string, unknown>[] = [];
  const financialRows: Record<string, unknown>[] = [];
  const ledgerRows: Record<string, unknown>[] = [];
  const auditRows: Record<string, unknown>[] = [];
  let total = 0;
  let credited = 0;
  for (const member of members) {
    total += member.paidAmount;
    credited += member.credit;
    const holderId =
      member.entry.characterId ?? member.entry.imperialCharacterId ?? member.entry.nppId!;
    const creditKey = `${member.creditTarget.collection}:${String(holderId)}`;
    const credit = credits.get(creditKey) ?? {
      id: holderId,
      collection: member.creditTarget.collection,
      path: member.creditTarget.path,
      amount: 0,
    };
    credit.amount += member.credit;
    credits.set(creditKey, credit);
    const receipts = payoutReceiptDocs({
      fund,
      entry: member.entry,
      receiptKey: `${key}:${member.entry._id}`,
      settlementKey: key,
      holderId,
      holder: member.holder,
      credit: member.credit,
      paidAmount: member.paidAmount,
      units: member.units,
      remainingUnits: member.remainingUnits,
      nav: member.nav,
      turn,
      audit,
      nppCurrency: member.nppCurrency,
      now,
    });
    fundRows.push(receipts.fund);
    financialRows.push(receipts.financial);
    ledgerRows.push(...receipts.ledger);
    if (receipts.audit) auditRows.push(receipts.audit);
  }
  const projections: TransitionProjection[] = [
    { collection: "indexFundTransactions", inserts: fundRows, note: "Fund payout receipts" },
    { collection: "financialTxLog", inserts: financialRows, note: "Cash witnesses" },
    ...(ledgerRows.length
      ? [{ collection: "ledgerEntries", inserts: ledgerRows, note: "Payout ledger witnesses" }]
      : []),
    ...(auditRows.length
      ? [{ collection: "actionAuditLog", inserts: auditRows, note: "Queued payout audits" }]
      : []),
  ];
  // A fund that pays in another currency converts at payout time; the anchor
  // side leaves the fund and the native side lands in wallets. One burn and one
  // mint state that conversion for the whole book, exactly as each single claim
  // states it for itself.
  const fxLegs: BankingTransition["legs"] =
    credited === total
      ? []
      : [
          {
            kind: "burn",
            amount: total,
            note: "Anchor side of the frozen fund-to-wallet conversion",
          },
          { kind: "mint", amount: credited, note: "Native side of the same frozen conversion" },
        ];
  return {
    key,
    kind: "fund_queued_redemption_batch",
    turn,
    currency: fund.anchorCurrencyCode,
    legs: [
      {
        kind: "debit",
        amount: total,
        collection: "indexFunds",
        path: "cashAnchor",
        filter: { _id: fund._id },
        note: "Queued payouts, paid together",
      },
      ...[...credits.values()].map((credit) => ({
        kind: "credit" as const,
        amount: credit.amount,
        collection: credit.collection,
        path: credit.path,
        filter: { _id: credit.id },
        note: "This holder's queued payouts",
      })),
      ...fxLegs,
    ],
    projections,
    event: {
      kind: "prop.traded",
      command: "fund_queued_redemption_batch",
      amount: total,
      meta: { fundId: String(fund._id), members: members.length },
    },
  };
}

/** Close members the landed receipt paid. Idempotent: the marker is removed with the close. */
async function closeMembers(db: Db, key: string, members: MarkedEntry[]) {
  if (!members.length) return;
  return indexFundRedemptionQueueCollection<Document>(db).bulkWrite(
    closeMarkedMemberWrites(key, members),
    { ordered: false }
  );
}

function closeMarkedMemberWrites(
  key: string,
  members: MarkedEntry[]
): AnyBulkWriteOperation<Document>[] {
  const now = new Date();
  return members.map(({ _id, payoutBatch: m }) => ({
    updateOne: {
      filter: { _id, status: "processing", "payoutBatch.key": key },
      update: {
        $set: {
          status: redemptionEntryStatusAfterPayout(m.remainingUnits),
          units: m.remainingUnits,
          paidAmountAnchor: m.priorPaid + m.paidAmount,
          requestedAmountAnchor: m.remainingUnits * m.nav,
          updatedAt: now,
        },
        $unset: { processingStartedAt: "", payoutBatch: "" },
      },
    },
  }));
}

/** Return members whose cash never moved to the queue, unchanged. */
async function releaseMembers(db: Db, key: string, members: MarkedEntry[]) {
  if (!members.length) return;
  await indexFundRedemptionQueueCollection<Document>(db).bulkWrite(
    members.map(({ _id, payoutBatch: m }) => ({
      updateOne: {
        filter: { _id, "payoutBatch.key": key },
        update: {
          $set: { status: m.priorStatus },
          $unset: {
            settlementClaimId: "",
            payoutBatch: "",
            processingStartedAt: "",
            processingTurn: "",
          },
        },
      },
    })),
    { ordered: false }
  );
}

async function rejectedWithoutCash(db: Db, key: string) {
  const record = await bankMoneyMovesCollection<BatchJournalRecord>(db).findOne(
    { _id: key },
    { projection: { status: 1, legs: 1 } }
  );
  return record?.status === "rejected" && record.legs.every((leg) => !leg.applied);
}

/** Count in-flight receipts for undelivered credits in one holder collection. */
async function inFlightCreditReceipts(
  db: Db,
  collection: BatchCreditCollection,
  ids: unknown[],
  key: string
): Promise<number> {
  return db.collection(collection).countDocuments({
    _id: { $in: ids },
    "pendingMoneyMoveReceipt.key": key,
  } as Document);
}

/**
 * Credits the batch can no longer deliver: the fund debit landed, and each
 * undelivered credit was refused, lost its holder mid-pass ("no target"), or
 * was never attempted because an earlier one stopped delivery. Returns
 * undefined when any undelivered target still holds an in-flight receipt for
 * this move: that credit may have landed, so only reconciliation may decide.
 */
async function undeliverableCredits(db: Db, record: BatchJournalRecord) {
  const debit = record.legs.find((leg) => leg.kind === "debit");
  if (record.status !== "partial" || !debit?.applied || debit.collection !== "indexFunds")
    return undefined;
  const open = record.legs.filter((leg) => leg.kind === "credit" && !leg.applied);
  if (
    !open.length ||
    open.some((leg) => !BATCH_CREDIT_COLLECTIONS.has(leg.collection as BatchCreditCollection))
  )
    return undefined;
  const inFlight = await Promise.all(
    [...BATCH_CREDIT_COLLECTIONS].map((collection) => {
      const ids = open.filter((leg) => leg.collection === collection).map((leg) => leg.filter?._id);
      return ids.length > 0 && inFlightCreditReceipts(db, collection, ids, record._id);
    })
  );
  if (inFlight.some(Boolean)) return undefined;
  return open;
}

/**
 * Settle a batch whose credits cannot all be delivered (a holder disappeared
 * mid-pass). Return the undelivered amount to the fund, publish the receipts
 * of the members that were paid, and close the original receipt so its
 * undelivered legs are never retried; then close the paid members and release
 * the unpaid ones, which stay owed. Every step is keyed, so a crash anywhere
 * replays to the same end.
 */
async function compensateRefusals(
  db: Db,
  record: BatchJournalRecord,
  members: MarkedEntry[],
  turn: number
): Promise<number> {
  const refused = new Map<string, number>();
  for (const leg of record.legs) {
    if (leg.kind !== "credit" || leg.applied) continue;
    const key = `${String(leg.collection)}:${String(leg.filter?._id)}`;
    refused.set(key, (refused.get(key) ?? 0) + leg.amount);
  }
  const debit = record.legs.find((leg) => leg.kind === "debit")!;
  const paid = members.filter((m) => !refused.has(queuedRedemptionHolderKey(m)));
  const unpaid = members.filter((m) => refused.has(queuedRedemptionHolderKey(m)));
  const keep = new Set(paid.flatMap((m) => payoutReceiptIds(`${record._id}:${m._id}`)));
  const receipts = (record.projections ?? []).flatMap(({ projection }) => {
    const rows = (projection.inserts ?? []).filter((row) => keep.has(String(row._id)));
    return rows.length ? [{ ...projection, inserts: rows }] : [];
  });
  // The refund is what the fund actually paid out, in anchor, for the members
  // whose credit never landed. Their credit is native, so summing the refused
  // legs would return the wrong amount for a converted payout. A refused leg
  // whose queue row is gone falls back to its own amount.
  const refundByHolder = new Map<string, number>();
  for (const member of unpaid) {
    const holderKey = queuedRedemptionHolderKey(member);
    refundByHolder.set(
      holderKey,
      (refundByHolder.get(holderKey) ?? 0) + member.payoutBatch.paidAmount
    );
  }
  let amount = 0;
  for (const [holderKey, refusedAmount] of refused)
    amount += refundByHolder.get(holderKey) ?? refusedAmount;
  const refund: BankingTransition = {
    key: `${record._id}:refund`,
    kind: "fund_redemption_refund",
    turn,
    currency: record.currency ?? "USD",
    legs: [
      {
        kind: "credit",
        amount,
        collection: "indexFunds",
        filter: { _id: debit.filter?._id },
        path: "cashAnchor",
        note: "Return the refused payouts to the fund",
      },
      { kind: "mint", amount, note: "Contra for the undelivered part of the original debit" },
    ],
    projections: [
      ...receipts,
      {
        collection: MONEY_MOVE_COLLECTION,
        filter: { _id: record._id },
        update: {
          $set: {
            status: "rejected",
            error: "Refused batch credits compensated",
            compensationKey: `${record._id}:refund`,
          },
        },
        note: "Close the batch once refused cash is back and paid receipts are published",
      },
    ],
    event: { kind: "prop.traded", command: "fund_redemption_refund" },
  };
  let settled = await settleTransition(db, refund);
  if (settled.status === "replayed" && settled.error)
    settled = await resumeSettlement(db, refund.key);
  if (!landed(settled))
    throw new Error(settled.error ?? `Queued payout batch ${record._id} refund is incomplete`);
  await closeMembers(db, record._id, paid);
  await releaseMembers(db, record._id, unpaid);
  return paid.length;
}

/** Finish a batch from its journal receipt and close or release its members. */
async function conclude(
  db: Db,
  key: string,
  members: MarkedEntry[],
  result: { status: string; error?: string },
  turn: number
): Promise<number> {
  if (landed(result)) {
    await closeMembers(db, key, members);
    return members.length;
  }
  if (result.status === "rejected" && (await rejectedWithoutCash(db, key))) {
    await releaseMembers(db, key, members);
    return 0;
  }
  const record = await bankMoneyMovesCollection<BatchJournalRecord>(db).findOne({ _id: key });
  // Already compensated: replay the refund and the member updates.
  if (record?.compensationKey) return compensateRefusals(db, record, members, turn);
  if (record && (await undeliverableCredits(db, record)))
    return compensateRefusals(db, record, members, turn);
  throw new Error(result.error ?? `Queued payout batch ${key} requires recovery`);
}

const cleanSettlementTarget = {
  pendingMoneyMoveReceipt: { $exists: false },
  pendingSettlementProjection: { $exists: false },
};

type PayoutPlan = { plan: BankingTransition; closes: AnyBulkWriteOperation<Document>[] };

function holderCreditWrites(plans: readonly PayoutPlan[]) {
  const credits = new Map<
    string,
    {
      collection: string;
      id: ObjectId;
      paths: Map<string, number[]>;
    }
  >();
  for (const { plan } of plans) {
    for (const leg of plan.legs) {
      if (leg.kind !== "credit") continue;
      const collection = leg.collection!;
      if (!BATCH_CREDIT_COLLECTIONS.has(collection as BatchCreditCollection)) return;
      const id = leg.filter?._id as ObjectId;
      const key = `${collection}:${id}`;
      const target = credits.get(key) ?? { collection, id, paths: new Map<string, number[]>() };
      const path = leg.path!;
      const amounts = target.paths.get(path) ?? [];
      amounts.push(leg.amount);
      target.paths.set(path, amounts);
      credits.set(key, target);
    }
  }
  const ops = new Map<string, AnyBulkWriteOperation<Document>[]>();
  for (const { collection, id, paths } of credits.values()) {
    const guards: Document[] = [];
    const amountByPath: Record<string, number> = {};
    let count = 0;
    for (const [path, amounts] of paths) {
      count += amounts.length;
      amountByPath[path] = amounts[0]!;
    }
    const now = new Date();
    const update =
      count === paths.size
        ? {
            $inc: { ...amountByPath, moneyMoveRevision: count },
            $set: { updatedAt: now },
          }
        : [
            {
              $set: {
                updatedAt: now,
                moneyMoveRevision: { $add: [{ $ifNull: ["$moneyMoveRevision", 0] }, count] },
                ...Object.fromEntries(
                  [...paths].map(([path, amounts]) => {
                    let opening: Document = { $ifNull: [`$${path}`, 0] };
                    for (const amount of amounts) {
                      const closing = { $add: [opening, amount] };
                      guards.push({
                        $expr: {
                          $and: [
                            { $ne: [closing, opening] },
                            { $lte: [{ $abs: closing }, Number.MAX_VALUE] },
                            {
                              $lte: [
                                {
                                  $abs: { $subtract: [{ $subtract: [closing, opening] }, amount] },
                                },
                                Math.max(0.005, Math.abs(amount) * 1e-12),
                              ],
                            },
                          ],
                        },
                      });
                      opening = closing;
                    }
                    return [path, opening];
                  })
                ),
              },
            },
          ];
    if (count === paths.size)
      for (const [path, amount] of Object.entries(amountByPath))
        guards.push(representedCashDelta(path, amount));
    const writes = ops.get(collection) ?? [];
    writes.push({
      updateOne: { filter: { _id: id, ...cleanSettlementTarget, $and: guards }, update },
    });
    ops.set(collection, writes);
  }
  return ops;
}

async function settlePayoutPlans(
  db: Db,
  members: readonly PayoutPlan[],
  deferAudit?: QueuedPayoutAuditContext
): Promise<boolean> {
  if (
    boundSession(db) ||
    typeof db.client?.startSession !== "function" ||
    members.some(({ plan }) => checkBalancedTransfer(plan.legs).length)
  )
    return false;
  const targets = holderCreditWrites(members);
  if (!targets) return false;
  const plans = members.map(({ plan }) => plan);
  const now = new Date();
  try {
    await withSessionDb(db, async (tx) => {
      await requireFreshBankStageKeys(
        tx,
        plans.map(({ key }) => key)
      );
      const closes = members.flatMap((member) => member.closes);
      const closed = await indexFundRedemptionQueueCollection<Document>(tx).bulkWrite(closes, {
        ordered: false,
      });
      if (closed.matchedCount !== closes.length) throw new BankStageBatchGuardMiss();
      const debits = plans.map(({ legs: [debit] }) => ({
        updateOne: {
          filter: {
            ...debit!.filter,
            cashAnchor: { $gte: debit!.amount },
            ...representedCashDelta("cashAnchor", -debit!.amount),
            ...cleanSettlementTarget,
          },
          update: {
            $inc: { cashAnchor: -debit!.amount, moneyMoveRevision: 1 },
            $set: { updatedAt: now },
          },
        },
      }));
      const funds = indexFundsCollection(tx);
      const debited =
        debits.length === 1
          ? await funds.updateOne(debits[0]!.updateOne.filter, debits[0]!.updateOne.update)
          : await funds.bulkWrite(debits, { ordered: false });
      if (debited.matchedCount !== debits.length) throw new BankStageBatchGuardMiss();
      const credit = async (target: Collection<Document>, name: string) => {
        const writes = targets.get(name);
        if (!writes?.length) return;
        const credited = await target.bulkWrite(writes, { ordered: false });
        if (credited.matchedCount !== writes.length) throw new BankStageBatchGuardMiss();
      };
      await credit(nppsCollection<Document>(tx), "npps");
      await credit(charactersCollection<Document>(tx), "characters");
      await credit(imperialCharactersCollection<Document>(tx), "imperialCharacters");
      await insertBankStageAliases(tx, plans[0]!.key, plans);
      const insertions = new Map<string, Document[]>();
      for (const { projections } of plans)
        for (const { collection, inserts } of projections) {
          const rows = insertions.get(collection) ?? [];
          rows.push(...(inserts ?? []));
          insertions.set(collection, rows);
        }
      const publish = (name: string, collection: Collection<Document>) => {
        const docs = insertions.get(name);
        return docs?.length ? collection.insertMany(docs) : undefined;
      };
      await publish("indexFundTransactions", indexFundTransactionsCollection<Document>(tx));
      await publish("ledgerEntries", ledgerEntriesCollection<Document>(tx));
      if (deferAudit) {
        await stageTurnFinancialLog(tx, {
          source: "fund",
          turn: plans[0]!.turn,
          entries: [],
          thresholds: deferAudit.thresholds,
          turnLengthMinutes: deferAudit.turnLength,
          financialDocs: insertions.get("financialTxLog"),
          auditDocs: insertions.get("actionAuditLog"),
        });
      } else {
        await publish("financialTxLog", financialTxLogCollection<Document>(tx));
        await publish("actionAuditLog", actionAuditLogCollection<Document>(tx));
      }
    });
  } catch (error) {
    if (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) return false;
    throw error;
  }
  for (const plan of plans)
    for (const leg of plan.legs) {
      if (leg.kind !== "debit" && leg.kind !== "credit") continue;
      forgetSettlementTarget(db, "cash", leg.collection!, leg.filter?._id as ObjectId);
    }
  return true;
}

export type QueuedPayoutBatchInput = {
  fund: IndexFund;
  members: PayoutBatchMember[];
  turn: number;
  audit: QueuedPayoutAuditContext;
};

export async function settleQueuedPayoutWave(
  db: Db,
  inputs: readonly QueuedPayoutBatchInput[],
  deferReporting: boolean
): Promise<number[] | undefined> {
  if (
    inputs.length < 2 ||
    new Set(inputs.map(({ fund }) => String(fund._id))).size !== inputs.length
  )
    return;
  if (
    inputs.some(
      ({ members }) => !members.length || members.some((member) => !validPayoutMember(member))
    )
  )
    return;
  const now = new Date();
  const plans = inputs.map(({ fund, members, turn, audit }) => {
    const key = `fund-redemption-batch:${fund._id}:${randomUUID()}`;
    const plan = batchPlan(fund, members, key, turn, audit);
    const closes: AnyBulkWriteOperation<Document>[] = members.map((member) => {
      const { entry, claimId, paidAmount, remainingUnits, nav } = member;
      return {
        updateOne: {
          filter: {
            _id: entry._id,
            fundId: fund._id,
            status: entry.status,
            units: entry.units,
            paidAmountAnchor: entry.paidAmountAnchor,
            holderKind: entry.holderKind,
            unitsBurnedAtRequest: true,
            ...(entry.nppId ? { nppId: entry.nppId } : {}),
            ...(entry.characterId ? { characterId: entry.characterId } : {}),
            ...(entry.imperialCharacterId
              ? { imperialCharacterId: entry.imperialCharacterId }
              : {}),
            redeemFxRate: entry.redeemFxRate ?? { $exists: false },
            payoutBatch: { $exists: false },
            payoutPlan: { $exists: false },
            pendingSettlementProjection: { $exists: false },
          },
          update: {
            $set: {
              status: redemptionEntryStatusAfterPayout(remainingUnits),
              units: remainingUnits,
              paidAmountAnchor: (entry.paidAmountAnchor ?? 0) + paidAmount,
              requestedAmountAnchor: remainingUnits * nav,
              updatedAt: now,
              processingTurn: turn,
              settlementClaimId: claimId,
            },
            $unset: { processingStartedAt: "" },
          },
        },
      };
    });
    return { plan, closes };
  });
  if (await settlePayoutPlans(db, plans, deferReporting ? inputs[0]!.audit : undefined))
    return inputs.map(({ members }) => members.length);
}

function validPayoutMember(m: PayoutBatchMember) {
  return (
    isBatchablePayout(m.entry) &&
    Number.isFinite(m.paidAmount) &&
    m.paidAmount > 0 &&
    Number.isFinite(m.credit) &&
    m.credit > 0 &&
    Number.isFinite(m.nav) &&
    m.nav > 0
  );
}

/**
 * Pay claimed, frozen-amount queued payouts through one receipt. Returns how
 * many members were paid. Members whose claim was lost to recovery are left
 * alone.
 */
export async function settleQueuedPayoutBatch(
  db: Db,
  input: QueuedPayoutBatchInput
): Promise<number> {
  return (await settlePayoutBatch(db, input, false)) ?? 0;
}

/** Fence pending entries with their exact batch quote in the same write. */
export function fenceAndSettleQueuedPayoutBatch(db: Db, input: QueuedPayoutBatchInput) {
  return settlePayoutBatch(db, input, true);
}

async function settlePayoutBatch(db: Db, input: QueuedPayoutBatchInput, fence: boolean) {
  const valid = input.members.filter(validPayoutMember);
  if (!valid.length) return 0;
  const key = `fund-redemption-batch:${input.fund._id}:${randomUUID()}`;
  const markers = valid.map((m) => ({
    member: m,
    marker: {
      key,
      paidAmount: m.paidAmount,
      credit: m.credit,
      units: m.units,
      remainingUnits: m.remainingUnits,
      nav: m.nav,
      priorPaid: m.entry.paidAmountAnchor ?? 0,
      priorStatus: m.entry.status,
    } satisfies PayoutBatchMarker,
  }));
  const queue = indexFundRedemptionQueueCollection<
    ClaimedRedemption & { payoutBatch?: PayoutBatchMarker }
  >(db);
  const now = new Date();
  const frozen = await queue.bulkWrite(
    markers.map(({ member: { entry, claimId }, marker }) => ({
      updateOne: {
        filter: {
          _id: entry._id,
          ...(fence
            ? {
                status: entry.status,
                units: entry.units,
                paidAmountAnchor: entry.paidAmountAnchor,
                pendingSettlementProjection: { $exists: false },
              }
            : { status: "processing", settlementClaimId: claimId, payoutPlan: { $exists: false } }),
          payoutBatch: { $exists: false },
        },
        update: {
          $set: {
            payoutBatch: marker,
            ...(fence
              ? {
                  status: "processing" as const,
                  settlementClaimId: claimId,
                  processingTurn: input.turn,
                  processingStartedAt: now,
                  updatedAt: now,
                }
              : {}),
          },
          ...(fence ? { $unset: { payoutPlan: "" } } : {}),
        },
      },
    })),
    { ordered: false }
  );
  const marked = ({ member, marker }: (typeof markers)[number]): MarkedEntry => ({
    _id: member.entry._id,
    nppId: member.entry.nppId,
    characterId: member.entry.characterId,
    imperialCharacterId: member.entry.imperialCharacterId,
    processingTurn: fence ? input.turn : member.entry.processingTurn,
    payoutBatch: marker,
  });
  if (fence && frozen.modifiedCount !== markers.length) {
    await releaseMembers(db, key, markers.map(marked));
    return null;
  }
  let members = markers;
  if (frozen.modifiedCount !== markers.length) {
    const ids = new Set(
      (
        await queue
          .find(
            { _id: { $in: markers.map((m) => m.member.entry._id) }, "payoutBatch.key": key },
            { projection: { _id: 1 } }
          )
          .toArray()
      ).map((row) => String(row._id))
    );
    members = markers.filter((m) => ids.has(String(m.member.entry._id)));
  }
  if (!members.length) return 0;
  const plan = batchPlan(
    input.fund,
    members.map((m) => m.member),
    key,
    input.turn,
    input.audit
  );
  const markedMembers = members.map(marked);
  if (await settlePayoutPlans(db, [{ plan, closes: closeMarkedMemberWrites(key, markedMembers) }]))
    return members.length;
  const result = await settleTransition(db, plan);
  return conclude(db, key, markedMembers, result, input.turn);
}

/**
 * Recover batch members a crashed pass left processing. A receipt that exists
 * is finished and its members closed or released from it. A receipt that was
 * never written moved no cash, so members claimed in an earlier turn go back
 * to the queue; this turn's are left for the next turn, matching single
 * payouts, in case the claiming pass is still running.
 */
export async function recoverPayoutBatches(
  db: Db,
  entries: MarkedEntry[],
  turn: number
): Promise<{ changed: boolean; recovered: number }> {
  const byKey = new Map<string, MarkedEntry[]>();
  for (const entry of entries) {
    const list = byKey.get(entry.payoutBatch.key) ?? [];
    list.push(entry);
    byKey.set(entry.payoutBatch.key, list);
  }
  let changed = false;
  let recovered = 0;
  if (!byKey.size) return { changed, recovered };
  const written = new Set(
    (
      await bankMoneyMovesCollection<BatchJournalRecord>(db)
        .find({ _id: { $in: [...byKey.keys()] } }, { projection: { _id: 1 } })
        .toArray()
    ).map((row) => row._id)
  );
  for (const [key, members] of byKey) {
    if (!written.has(key)) {
      const stale = members.filter(
        (m) => m.processingTurn !== undefined && m.processingTurn < turn
      );
      await releaseMembers(db, key, stale);
      changed ||= stale.length > 0;
      continue;
    }
    const result = await resumeSettlement(db, key);
    recovered += await conclude(db, key, members, result, turn);
    changed = true;
  }
  return { changed, recovered };
}
