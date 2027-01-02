/** Atomic replica-set transaction path for fresh producer-economy cash settlement. */
import {
  ObjectId,
  type AnyBulkWriteOperation,
  type ClientSession,
  type Collection,
  type Db,
  type Document,
} from "mongodb";
import type { BankingTransition, TransitionLeg } from "@/lib/banking/rules/boundary";
import { checkBalancedTransfer } from "@/lib/banking/rules/invariants";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";
import { reviveObjectIds } from "@/lib/banking/settlementEncoding";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import {
  RequiredTransactionCleanupError,
  runRequiredTransaction,
} from "@/lib/db/runRequiredTransaction";
import { boundSession } from "@/lib/db/sessionDb";
import { assertTransactionSupportAtBoot } from "@/lib/db/transactionSupport";

export const MAX_PRODUCER_TX_LEGS = 10_000;
const TX_BULK_BATCH_SIZE = 1_000;
const TX_TIMEOUT_MS = 60_000;
const TX_MAX_COMMIT_TIME_MS = 15_000;

export type ProducerTxOutcome =
  | { kind: "fallback" }
  | { kind: "applied" | "replayed"; key: string }
  | { kind: "rejected"; key: string; error: string };

class ProducerTxGuardError extends Error {
  constructor(
    readonly collection: string,
    readonly missed: number,
    readonly batchSize: number,
    readonly sampleNote?: string
  ) {
    super(
      `Producer cash transaction aborted: ${missed} of ${batchSize} guard(s) failed in ${collection}${sampleNote ? ` (e.g. ${sampleNote})` : ""}`
    );
    this.name = "ProducerTxGuardError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

interface JournalStatusRow {
  _id: string;
  status?: string;
  error?: string;
}

function isReservedPath(path: string): boolean {
  return (
    path === "_id" ||
    path === "pendingMoneyMoveReceipt" ||
    path === "moneyMoveRevision" ||
    path === "settledKeys" ||
    path.startsWith("pendingMoneyMoveReceipt.") ||
    path.startsWith("moneyMoveRevision.") ||
    path.startsWith("settledKeys.")
  );
}

function hasValidTargetId(id: unknown): id is string | number | ObjectId {
  return (
    typeof id === "string" ||
    (typeof id === "number" && Number.isFinite(id)) ||
    id instanceof ObjectId
  );
}

function isTxEligibleLeg(leg: TransitionLeg): boolean {
  if (leg.kind !== "debit" && leg.kind !== "credit") return false;
  if (!Number.isFinite(leg.amount) || leg.amount < 0) return false;
  if (leg.amount === 0) return true;
  if (leg.collection !== "corporations" && leg.collection !== "producerEconomyAccounts")
    return false;
  if (!leg.path || !leg.filter) return false;
  if (!hasValidTargetId(reviveObjectIds(leg.filter)._id)) return false;
  if (leg.inc !== undefined) return false;
  if (isReservedPath(leg.path)) return false;
  if (leg.set && Object.keys(leg.set).some(isReservedPath)) return false;
  return true;
}

function isTxEligibleProjection(projection: BankingTransition["projections"][number]): boolean {
  return (
    projection.collection === "ledgerEntries" &&
    projection.insert !== undefined &&
    projection.inserts === undefined &&
    projection.filter === undefined &&
    projection.update === undefined &&
    projection.pipelineUpdate === undefined &&
    projection.insert._id !== undefined
  );
}

async function writeTxCashEntries(
  collection: Collection<Document>,
  collectionName: string,
  entries: { op: AnyBulkWriteOperation<Document>; note?: string }[],
  session: ClientSession
): Promise<void> {
  const batches: { op: AnyBulkWriteOperation<Document>; note?: string }[][] = [];
  for (let start = 0; start < entries.length; start += TX_BULK_BATCH_SIZE) {
    batches.push(entries.slice(start, start + TX_BULK_BATCH_SIZE));
  }
  await batches.reduce<Promise<void>>(
    (prev, batch) =>
      prev.then(async () => {
        const written = await collection.bulkWrite(
          batch.map((entry) => entry.op),
          { session, ordered: false }
        );
        if (written.matchedCount !== batch.length) {
          throw new ProducerTxGuardError(
            collectionName,
            batch.length - written.matchedCount,
            batch.length,
            batch[0]?.note
          );
        }
      }),
    Promise.resolve()
  );
}

/**
 * Settle a fresh `producer-economy` transition in one replica-set transaction.
 * Returns `{ kind: "fallback" }` for standalone DBs, nested sessions, oversized
 * cohorts, or existing non-applied journal records so `moneyMove.ts` handles them.
 */
export async function trySettleProducerCashTx(
  db: Db,
  transition: BankingTransition,
  options?: { checkExistingFirst?: boolean }
): Promise<ProducerTxOutcome> {
  if (transition.kind !== "producer-economy") return { kind: "fallback" };
  if (!db.client || boundSession(db)) return { kind: "fallback" };
  if (transition.legs.length > MAX_PRODUCER_TX_LEGS) return { kind: "fallback" };
  if (!transition.legs.every(isTxEligibleLeg)) return { kind: "fallback" };
  if (!transition.projections.every(isTxEligibleProjection)) return { kind: "fallback" };
  if (!(await assertTransactionSupportAtBoot())) return { kind: "fallback" };

  const violations = checkBalancedTransfer(transition.legs, transition.key);
  if (violations.length > 0) {
    return { kind: "rejected", key: transition.key, error: violations[0].detail };
  }

  const journal = bankMoneyMovesCollection<JournalStatusRow>(db);
  if (options?.checkExistingFirst) {
    const prior = await journal.findOne(
      { _id: transition.key },
      { projection: { status: 1, error: 1 } }
    );
    if (prior) {
      if (prior.status === "applied") return { kind: "replayed", key: transition.key };
      if (prior.status === "rejected") {
        return {
          kind: "rejected",
          key: transition.key,
          error: prior.error ?? "Original settlement was rejected",
        };
      }
      return { kind: "fallback" };
    }
  }

  const now = new Date();
  const activeLegs = transition.legs.filter((leg) => leg.amount > 0);
  const opsByCollection = new Map<
    string,
    Array<{ op: AnyBulkWriteOperation<Document>; note: string }>
  >();
  let debitCount = 0;
  let creditCount = 0;
  for (const leg of activeLegs) {
    const signedDelta = leg.kind === "debit" ? -leg.amount : leg.amount;
    if (leg.kind === "debit") debitCount++;
    else creditCount++;
    const revivedFilter = reviveObjectIds(leg.filter!);
    const setFields = leg.set ? reviveObjectIds(leg.set) : undefined;
    const filter = {
      $and: [
        revivedFilter,
        representedCashDelta(leg.path!, signedDelta),
        ...(leg.kind === "debit" ? [{ [leg.path!]: { $gte: leg.amount } }] : []),
      ],
    };
    const update = {
      $inc: { [leg.path!]: signedDelta },
      $set: { updatedAt: now, ...setFields },
    };
    const bucket = opsByCollection.get(leg.collection!) ?? [];
    bucket.push({
      op: { updateOne: { filter, update } },
      note: leg.note,
    });
    opsByCollection.set(leg.collection!, bucket);
  }

  const ledgerDocs = transition.projections.map(
    (projection) => reviveObjectIds(projection.insert!) as Document
  );
  const receipt: Document = {
    _id: transition.key,
    kind: transition.kind,
    transitionKind: transition.kind,
    turn: transition.turn,
    currency: transition.currency,
    status: "applied",
    txSettled: true,
    legCount: activeLegs.length,
    debitCount,
    creditCount,
    legs: [],
    projections: [],
    event: transition.event,
    createdAt: now,
    completedAt: now,
  };

  try {
    return await runRequiredTransaction<ProducerTxOutcome>(
      async (session) => {
        const existing = await journal.findOne(
          { _id: transition.key },
          { session, projection: { status: 1, error: 1 } }
        );
        if (existing) {
          if (existing.status === "applied") return { kind: "replayed", key: transition.key };
          if (existing.status === "rejected") {
            return {
              kind: "rejected",
              key: transition.key,
              error: existing.error ?? "Original settlement was rejected",
            };
          }
          return { kind: "fallback" };
        }

        for (const [collectionName, entries] of opsByCollection) {
          const collection =
            collectionName === "corporations"
              ? corporationsCollection<Document>(db)
              : producerEconomyAccountsCollection<Document>(db);
          await writeTxCashEntries(collection, collectionName, entries, session);
        }

        if (ledgerDocs.length > 0) {
          await ledgerEntriesCollection<Document>(db).insertMany(ledgerDocs, { session });
        }

        await bankMoneyMovesCollection<Document>(db).insertOne(receipt, { session });
        return { kind: "applied", key: transition.key };
      },
      { client: db.client, timeoutMS: TX_TIMEOUT_MS, maxCommitTimeMS: TX_MAX_COMMIT_TIME_MS }
    );
  } catch (error) {
    if (error instanceof RequiredTransactionCleanupError) {
      return error.committedResult as ProducerTxOutcome;
    }
    if (error instanceof ProducerTxGuardError) {
      return { kind: "rejected", key: transition.key, error: error.message };
    }
    throw error;
  }
}
