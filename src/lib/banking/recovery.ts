/**
 * The recovery worker.
 *
 * Everything the banking subsystem writes is claimed before it moves and
 * stamped as it lands, so a crash anywhere leaves a record that says exactly
 * what remains. This is the pass that reads those records and finishes them:
 *
 * - settlement records still `partial` from an earlier turn are resumed from
 *   the journal (legs that did not land, then projections that did not);
 * - estates claimed for resolution on an earlier turn and never settled are
 *   run to completion under their original claim, whether the claim was a
 *   failure or a revocation.
 *
 * It runs at the start of every banking turn, before any new flow, so a turn
 * never builds on money that is still in flight from the last one; and an
 * admin can run it on demand. It never guesses: a resumed leg keeps its guard,
 * and a record it cannot finish is reported, not forced.
 */

import * as Sentry from "@sentry/nextjs";
import type { AnyBulkWriteOperation, Db, Document, Filter, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import {
  type MoneyMoveRecord,
  type MoneyMoveRecordLeg,
  type MoneyMoveStatus,
} from "@/lib/banking/moneyMove";
import { resumeSettlement } from "@/lib/banking/settlementJournal";
import { resolveFailedBankDepositors } from "@/lib/banking/insurance";
import { revokeCharter } from "@/lib/banking/charter";
import { countBankingEvent, recordBankingStage } from "@/lib/banking/telemetry";
import { lifecycleStage } from "@/lib/banking/rules/lifecycle";
import { recoverPropForexFees } from "./propForexFees";
import { loadBankingPolicy } from "./policy";
import type { BankingPolicySnapshot } from "./rules/policy";
import { recoverConstructionServiceLeases } from "./constructionServiceLease";
import { recoverConstructionAdmissions } from "./constructionAdmission";
import { recoverConstructionFunding } from "./constructionFinance";
import { recoverConstructionSales } from "./constructionSale";
import { listDefaultedConstructionCollateral } from "./constructionForeclosure";
import { recoverConstructionCancellations } from "./constructionCancellation";
import { resumePrimaryUnderwritingLeases } from "./underwritingSettlement";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

export interface BankingRecoverySummary {
  turn: number;
  /** Keys whose legs and projections were finished from the record. */
  resumedSettlements: string[];
  /** Keys that still could not be finished, with why. */
  stillPartial: Array<{ key: string; kind: string; turn?: number; error: string }>;
  /** Estates whose claimed resolution or revocation was run to completion. */
  estatesRecovered: string[];
  /** Estates still in resolution after this pass, with why. */
  estatesStillResolving: Array<{ bankId: string; claimedTurn: number; error: string }>;
}

export interface BankingRecoveryOptions {
  /** Skip non-authoritative turn backoff scheduling (for manual operator runs). */
  ignoreBackoff?: boolean;
}

const MAX_RECORDS_PER_PASS = 200;
/** Above this many unapplied legs, leave target checking to the resume itself. */
const MAX_PREFLIGHT_LEGS = 1_000;
const MAX_RECOVERY_BACKOFF_TURNS = 16;

interface UnfinishedMoveRow {
  _id: string;
  kind: string;
  turn?: number;
  status: MoneyMoveStatus;
  createdAt?: Date;
  ackRevision?: number;
  legs?: MoneyMoveRecordLeg[];
  genericMoneyMoveVersion?: number;
  moneyMoveBindingError?: string;
  batchIndependentDebits?: boolean;
  atomicDocument?: unknown;
  legacyInterestBatch?: unknown;
  locSettlement?: unknown;
  treasuryReserveTransfer?: unknown;
  recoveryAttempts?: number;
  nextRecoveryTurn?: number;
}

const UNFINISHED_MOVE_PROJECTION = {
  kind: 1,
  turn: 1,
  status: 1,
  createdAt: 1,
  ackRevision: 1,
  legs: 1,
  genericMoneyMoveVersion: 1,
  moneyMoveBindingError: 1,
  batchIndependentDebits: 1,
  atomicDocument: 1,
  legacyInterestBatch: 1,
  locSettlement: 1,
  treasuryReserveTransfer: 1,
  recoveryAttempts: 1,
  nextRecoveryTurn: 1,
} as const;

function recoveryBackoffTurns(attempts: number): number {
  return Math.min(MAX_RECOVERY_BACKOFF_TURNS, 2 ** Math.max(0, attempts - 1));
}

type BackoffDoc = Document & { _id: string };

function buildRecoveryBackoffOp(
  key: string,
  turn: number,
  priorAttempts: number | undefined
): AnyBulkWriteOperation<BackoffDoc> {
  const attempts = Math.max(0, priorAttempts ?? 0) + 1;
  const nextRecoveryTurn = turn + recoveryBackoffTurns(attempts);
  return {
    updateOne: {
      filter: { _id: key, projectionsCompletedAt: { $exists: false } },
      update: { $set: { recoveryAttempts: attempts, nextRecoveryTurn } },
    },
  };
}

function targetIdentity(id: unknown): string {
  return `${typeof id}:${String(id)}`;
}

/**
 * Checks unapplied non-mint/burn leg targets across all candidate records with
 * one `$in` query per target collection. Missing recipients cannot resume, so
 * deferring them avoids re-reading multi-leg journals on every banking turn.
 */
async function missingSettlementTargetsByRecord(
  db: Db,
  records: ReadonlyArray<{ eligible: boolean; legs?: MoneyMoveRecordLeg[] }>
): Promise<Array<Array<{ index: number; collection: string; id: unknown }>>> {
  const perRecord: Array<Array<{ index: number; collection: string; id: unknown }>> = records.map(
    () => []
  );
  const byCollection = new Map<string, Map<string, unknown>>();
  records.forEach((record, recordIndex) => {
    if (!record.eligible || !record.legs?.length || record.legs.length > MAX_PREFLIGHT_LEGS) return;
    const refs: Array<{ index: number; collection: string; id: unknown }> = [];
    record.legs.forEach((leg, legIndex) => {
      if (leg.applied) return;
      if (leg.kind === "mint" || leg.kind === "burn") return;
      if (!leg.collection || !leg.filter || leg.filter._id === undefined) return;
      refs.push({ index: legIndex, collection: leg.collection, id: leg.filter._id });
    });
    if (refs.length === 0) return;
    perRecord[recordIndex] = refs;
    for (const ref of refs) {
      const ids = byCollection.get(ref.collection) ?? new Map<string, unknown>();
      const key = targetIdentity(ref.id);
      if (!ids.has(key)) ids.set(key, ref.id);
      byCollection.set(ref.collection, ids);
    }
  });
  if (byCollection.size === 0) return perRecord;

  const existingByCollection = new Map<string, Set<string>>();
  await Promise.all(
    [...byCollection].map(async ([collection, ids]) => {
      const present = await existingTargetIds(
        db,
        collection,
        [...ids.values()].map((id) => ({ id }))
      );
      existingByCollection.set(collection, present);
    })
  );
  return perRecord.map((refs) =>
    refs.filter((ref) => !existingByCollection.get(ref.collection)?.has(targetIdentity(ref.id)))
  );
}

async function existingTargetIds(
  db: Db,
  collection: string,
  rows: ReadonlyArray<{ id: unknown }>
): Promise<Set<string>> {
  const found = await db
    .collection(collection)
    .find({ _id: { $in: rows.map((row) => row.id) } } as unknown as Filter<Document>, {
      projection: { _id: 1 },
    })
    .toArray();
  return new Set(found.map((row) => targetIdentity(row._id)));
}

function toPreloadedMoveRecord(row: UnfinishedMoveRow): MoneyMoveRecord | undefined {
  if (!row.legs) return undefined;
  return {
    _id: row._id,
    kind: row.kind,
    turn: row.turn,
    status: row.status,
    ackRevision: row.ackRevision,
    legs: row.legs,
    genericMoneyMoveVersion: row.genericMoneyMoveVersion,
    moneyMoveBindingError: row.moneyMoveBindingError,
    batchIndependentDebits: row.batchIndependentDebits,
    atomicDocument: row.atomicDocument,
    legacyInterestBatch: row.legacyInterestBatch,
    locSettlement: row.locSettlement,
    treasuryReserveTransfer: row.treasuryReserveTransfer,
    createdAt: row.createdAt ?? new Date(0),
  };
}

/**
 * Finish what earlier turns left unfinished. `turn` is the in-flight turn:
 * only records and claims from turns BEFORE it are touched, because one from
 * this turn may still be running in another pass.
 */
export async function recoverBankingSettlements(
  db: Db,
  turn: number,
  preloadedPolicy?: BankingPolicySnapshot,
  options?: BankingRecoveryOptions
): Promise<BankingRecoverySummary> {
  const started = Date.now();
  const summary: BankingRecoverySummary = {
    turn,
    resumedSettlements: [],
    stillPartial: [],
    estatesRecovered: [],
    estatesStillResolving: [],
  };
  const policy = preloadedPolicy ?? (await loadBankingPolicy(db));
  const underwriting = await resumePrimaryUnderwritingLeases(db, turn);
  for (const row of underwriting) {
    if (row.error) {
      summary.stillPartial.push({
        key: row.key,
        kind: "primary_underwriting",
        error: row.error,
      });
    } else {
      summary.resumedSettlements.push(row.key);
    }
  }
  if (policy.constructionFinance) {
    const [pendingSectorRecovery, pendingServiceLeases] = await Promise.all([
      hasPendingConstructionSectorRecovery(db, turn),
      hasPendingConstructionServiceLeases(db, turn),
      recoverConstructionAdmissions(db, turn),
    ]).then(([sectorRecovery, serviceLeases]) => [sectorRecovery, serviceLeases] as const);
    if (pendingSectorRecovery) {
      const sales = await recoverConstructionSales(db, turn);
      for (const record of sales)
        summary.stillPartial.push({ ...record, kind: "construction_secured_sale" });
      const funding = await recoverConstructionFunding(db, turn);
      for (const record of funding)
        summary.stillPartial.push({ ...record, kind: "construction_funding" });
      const cancellations = await recoverConstructionCancellations(db, turn);
      for (const record of cancellations)
        summary.stillPartial.push({ ...record, kind: "construction_principal_first_refund" });
    }
    if (pendingServiceLeases) {
      const unfinished = await recoverConstructionServiceLeases(db, turn);
      for (const record of unfinished)
        summary.stillPartial.push({ ...record, kind: "loan_service" });
    }
    if (pendingSectorRecovery) await listDefaultedConstructionCollateral(db, turn);
  }
  const unfinishedForexFees = policy.propForexFees ? await recoverPropForexFees(db, turn) : [];
  for (const bankId of unfinishedForexFees)
    summary.stillPartial.push({
      key: `bank.prop.forex.fee:${bankId}`,
      kind: "bank.prop.forex.fee",
      error: "Funded forex fee still awaiting settlement",
    });

  // Estates first: their settlements are resumed inside the resolution
  // itself, under the estate's own claim, and a record the estate owns must
  // not be resumed beside it.
  const claimed = await corporationsCollection(db)
    .find({
      "bankCharter.resolutionClaimedTurn": { $lt: turn },
      "bankCharter.depositorsResolvedTurn": { $exists: false },
    })
    .project<Pick<Corporation, "_id" | "bankCharter">>({ bankCharter: 1 })
    .toArray();
  const estateKeys = new Set<string>();
  for (const corp of claimed) {
    const charter = corp.bankCharter;
    if (!charter || lifecycleStage(charter) !== "resolving") continue;
    const claimedTurn = charter.resolutionClaimedTurn ?? 0;
    const bankId = corp._id.toString();
    estateKeys.add(`deposit-book-return:${bankId}:failure:${claimedTurn}`);
    estateKeys.add(`deposit-book-return:${bankId}:revocation:${claimedTurn}`);
    const outcome = await recoverEstate(db, corp._id, charter, turn);
    if (outcome.ok) {
      summary.estatesRecovered.push(bankId);
      countBankingEvent(db, turn, "recoveredEstates");
    } else {
      summary.estatesStillResolving.push({ bankId, claimedTurn, error: outcome.error });
    }
  }

  const moves = bankMoneyMovesCollection<UnfinishedMoveRow>(db);
  const backoffFilter: Filter<UnfinishedMoveRow> = options?.ignoreBackoff
    ? {}
    : {
        $or: [{ nextRecoveryTurn: { $exists: false } }, { nextRecoveryTurn: { $lte: turn } }],
      };
  const [partialRows, unprojectedRows] = await Promise.all([
    moves
      .find(
        { status: "partial", turn: { $lt: turn }, ...backoffFilter },
        { projection: UNFINISHED_MOVE_PROJECTION }
      )
      .sort({ createdAt: 1 })
      .limit(MAX_RECORDS_PER_PASS)
      .toArray(),
    moves
      .find(
        {
          status: "applied",
          "projections.0": { $exists: true },
          projectionsCompletedAt: { $exists: false },
          turn: { $lt: turn },
          ...backoffFilter,
        },
        { projection: UNFINISHED_MOVE_PROJECTION }
      )
      .sort({ createdAt: 1 })
      .limit(MAX_RECORDS_PER_PASS)
      .toArray(),
  ]);
  const seenMoves = new Set<string>();
  const rowTime = (row: UnfinishedMoveRow) =>
    row.createdAt instanceof Date ? row.createdAt.getTime() : 0;
  const partial = [...partialRows, ...unprojectedRows]
    .filter((row) => {
      if (seenMoves.has(row._id)) return false;
      seenMoves.add(row._id);
      return true;
    })
    .sort((a, b) => rowTime(a) - rowTime(b))
    .slice(0, MAX_RECORDS_PER_PASS);
  const missingTargetsByRow = await missingSettlementTargetsByRecord(
    db,
    partial.map((record) => {
      const special =
        record.atomicDocument ||
        record.legacyInterestBatch ||
        record.locSettlement ||
        record.treasuryReserveTransfer;
      return {
        eligible: !estateKeys.has(record._id) && !special,
        legs: record.legs,
      };
    })
  );
  const backoffOps: AnyBulkWriteOperation<BackoffDoc>[] = [];
  for (const [index, record] of partial.entries()) {
    if (estateKeys.has(record._id)) continue;
    const missingTargets = missingTargetsByRow[index]!;
    if (missingTargets.length > 0) {
      const first = missingTargets[0];
      summary.stillPartial.push({
        key: record._id,
        kind: record.kind,
        turn: record.turn,
        error:
          `Settlement target ${first.collection}:${String(first.id)} for leg ${first.index} ` +
          `is missing; resume deferred until the target exists.`,
      });
      backoffOps.push(buildRecoveryBackoffOp(record._id, turn, record.recoveryAttempts));
      continue;
    }
    // One record that cannot be resumed (a malformed plan, a guard that
    // throws) is reported and left partial. It must not stop every later
    // record, or the rest of the banking turn, from running.
    let result: Awaited<ReturnType<typeof resumeSettlement>>;
    try {
      const preloaded = toPreloadedMoveRecord(record);
      result = await resumeSettlement(db, record._id, preloaded ? { preloaded } : undefined);
    } catch (error) {
      Sentry.captureException(error, {
        tags: { phase: "bankingRecovery", settlementKind: record.kind },
        extra: { key: record._id, recordTurn: record.turn, turn },
      });
      summary.stillPartial.push({
        key: record._id,
        kind: record.kind,
        turn: record.turn,
        error: error instanceof Error ? error.message : String(error),
      });
      backoffOps.push(buildRecoveryBackoffOp(record._id, turn, record.recoveryAttempts));
      continue;
    }
    if (result.status === "applied" || result.status === "replayed") {
      summary.resumedSettlements.push(record._id);
    } else {
      summary.stillPartial.push({
        key: record._id,
        kind: record.kind,
        turn: record.turn,
        error: result.error ?? `settlement ${result.status}`,
      });
      backoffOps.push(buildRecoveryBackoffOp(record._id, turn, record.recoveryAttempts));
    }
  }
  if (backoffOps.length > 0) {
    await bankMoneyMovesCollection<BackoffDoc>(db).bulkWrite(backoffOps, { ordered: false });
  }

  if (claimed.length > 0 || partial.length > 0) {
    recordBankingStage(db, turn, "recovery", Date.now() - started);
  }
  return summary;
}

async function hasPendingConstructionSectorRecovery(db: Db, turn: number): Promise<boolean> {
  const sector = await corporateSectorsCollection(db).findOne(
    {
      $or: [
        {
          "constructionFinancing.sale.turn": { $lt: turn },
          "constructionFinancing.sale.cleanupCompleted": { $ne: true },
          "constructionFinancing.sale.aborted": { $ne: true },
        },
        {
          "constructionFinancing.status": { $in: ["awaiting_approval", "funding", "building"] },
          "constructionFinancing.requestTransition.turn": { $lt: turn },
          "constructionFinancing.fundingCleanupCompleted": { $ne: true },
        },
        {
          "constructionFinancing.cancellation.turn": { $lt: turn },
          "constructionFinancing.cancellation.cleanupCompleted": { $ne: true },
        },
        {
          "constructionFinancing.status": "building",
          "constructionFinancing.defaultedTurn": { $lt: turn },
          "constructionFinancing.foreclosure": { $exists: false },
          "constructionFinancing.sale": { $exists: false },
          "constructionFinancing.escrowLocal": 0,
          constructionPropertyTransition: { $exists: false },
        },
      ],
    },
    { projection: { _id: 1 } }
  );
  return sector !== null;
}

async function hasPendingConstructionServiceLeases(db: Db, turn: number): Promise<boolean> {
  const bank = await corporationsCollection(db).findOne(
    {
      "bankConstructionFunding.kind": { $in: ["servicing", "recovery"] },
      "bankConstructionFunding.service.turn": { $lt: turn },
    },
    { projection: { _id: 1 } }
  );
  return bank !== null;
}

async function recoverEstate(
  db: Db,
  corporationId: ObjectId,
  charter: NonNullable<Corporation["bankCharter"]>,
  turn: number
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (charter.status === "failed") {
      const result = await resolveFailedBankDepositors(db, corporationId, turn);
      if (result.error) return { ok: false, error: result.error };
      if (!result.resolved) return { ok: false, error: "resolution did not settle" };
      return { ok: true };
    }
    if (charter.status === "active") {
      const result = await revokeCharter(
        db,
        corporationId,
        charter.pendingRevocationReason ?? "revocation finished by recovery"
      );
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }
    return { ok: false, error: `charter status ${charter.status} is not recoverable` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
