import {
  cashTargetKey,
  individualCashPreflightRows,
  preflightCashPrecisionWithTargets,
  type PreflightTargetRows,
} from "./preflightCashPrecision";
import { boundSession } from "@/lib/db/sessionDb";
import { representedCashDelta } from "./rules/representedCashDelta";
import { runInLanes } from "@/lib/turn/settlementLanes";
/**
 * One way to move money across documents on a database with no transactions.
 *
 * ## The failure this exists to stop
 *
 * Standalone Mongo has no multi-document transaction. Every banking flow that
 * touched two documents therefore had its own hand-rolled ordering rule, and
 * the rules disagreed. Some wrote the debit first, some the credit; some
 * stamped an idempotency key after the money moved, which is the worst of the
 * three because a retry after a crash re-runs the whole move and pays twice.
 * The charter switch and the admin unwind managed something worse still: they
 * credited the central bank's money pool with the deposit book while leaving
 * the matching cash in the bank, so the same money existed in two places.
 *
 * Three rules, enforced by this module rather than remembered at each call site:
 *
 * 1. **The key is claimed BEFORE any money moves.** An `insertOne` on a unique
 *    `_id` is the claim. A retry loses the insert and returns the recorded
 *    result instead of moving anything.
 * 2. **Legs must net to zero.** A move that creates or destroys money has to
 *    say so explicitly with a `mint` or `burn` leg, which is recorded and
 *    auditable, rather than being an arithmetic slip nobody notices for fifteen
 *    patches.
 * 3. **Debits are guarded in the write.** Each debit leg carries its own filter
 *    requiring the balance to be there, so it can never drive a balance
 *    negative on a stale read. A leg that fails to apply stops the move and
 *    leaves it `partial` for {@link listUnfinishedMoneyMoves}, which is a visible,
 *    repairable state rather than silent money loss.
 *
 * At-most-once, not at-least-once, and deliberately so: the two failure modes
 * are not symmetric. A double payment silently creates money and cannot be
 * detected after the fact, while a half-applied move is recorded as `partial`
 * with the legs that landed, which an operator can see and finish.
 */

import { isDeepStrictEqual } from "node:util";
import { ObjectId, type Collection, type Db, type Filter } from "mongodb";
import {
  legsNet,
  netTolerance,
  moneyMoveValuationError,
  type ValueLegKind,
} from "@/lib/banking/rules/invariants";
import { validEquityCustodyMutation } from "./rules/equityCustody";
import { countBankingEvent } from "@/lib/banking/telemetry";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import {
  settlementReadEpoch,
  settlementTargetSnapshot,
  rememberSettlementTarget,
  forgetSettlementTarget,
} from "./settlementReadSnapshot";

/** Collection holding the claim records. Also the repair queue. */
export const MONEY_MOVE_COLLECTION = "bankMoneyMoves";

/**
 * Money leaves a balance (`debit`, always guarded by a sufficiency filter),
 * arrives at one (`credit`), enters the world (`mint`: deposit insurance
 * backstop, central-bank liquidity) or leaves it (`burn`: write-off, uninsured
 * loss). The kinds and their signs are defined once, in the invariant catalog,
 * so the primitive and the checks that audit it cannot disagree.
 */
export type MoneyMoveLegKind = ValueLegKind;

export interface MoneyMoveLeg {
  kind: MoneyMoveLegKind;
  /** Positive magnitude. The sign is the leg kind's job, not the caller's. */
  amount: number;
  /** Frozen native-currency valuation for cross-currency transfers. */
  valuation?: { currencyCode: string; localPerAnchor: number };
  /** Collection the balance lives in. Omit for `mint` / `burn`. */
  collection?: string;
  /**
   * Document selector. Omit for `mint` / `burn`.
   *
   * Loosely typed on purpose: the balances this moves live in five collections
   * with three different `_id` types (ObjectId, currency code, country id), and
   * a generic parameter per leg would buy nothing but ceremony.
   */
  filter?: Record<string, unknown>;
  /** Dotted path of the numeric balance field. Omit for `mint` / `burn`. */
  path?: string;
  /** Additional `$set` applied with the same write (timestamps, status flips). */
  set?: Record<string, unknown>;
  /**
   * Additional non-money counters `$inc`ed in the same write, under the same
   * exactly-once receipt as the balance itself (e.g. a fiscal-position total
   * that mirrors the cash this leg delivers). Never balanced, never a balance.
   */
  inc?: Record<string, number>;
  /** What this leg is, for the audit record. */
  note: string;
}

/**
 * Where one side of a movement lands.
 *
 * Named because the same flow can have different destinations: a loan payment
 * to a live bank credits its vault, and the same payment to a bank that has
 * already been wound up credits whoever stood behind it. Passing the target in
 * is what stops that becoming two copies of the servicing code.
 */
export interface MoneyTarget {
  collection: string;
  filter: Record<string, unknown>;
  path: string;
  note: string;
}

export interface MoneyMove {
  /** Stable idempotency key. Same key = same move, forever. */
  key: string;
  /** What kind of flow this is, for the repair queue. */
  kind: string;
  turn?: number;
  /** Stable terms that distinguish a valued replay from a changed quote. */
  quoteIdentity?: unknown;
  legs: MoneyMoveLeg[];
  /**
   * Extra fields stored on the claim record in the same insert as the claim.
   * The settlement journal keeps its projections here, so a crash anywhere
   * after the claim leaves a record that already says what remains to do.
   */
  record?: Record<string, unknown>;
}

export type MoneyMoveStatus = "applied" | "partial" | "replayed" | "rejected";

export interface MoneyMoveResult {
  status: MoneyMoveStatus;
  /** Legs that were written. Index into `move.legs`. */
  applied: number[];
  /** Populated when a guarded debit did not apply, or the legs did not net. */
  error?: string;
}

export interface MoneyMoveRecordLeg {
  kind: MoneyMoveLegKind;
  amount: number;
  valuation?: { currencyCode: string; localPerAnchor: number };
  note: string;
  applied: boolean;
  refusal?: string;
  /**
   * The leg's target, kept on the record so a move that crashed between two
   * legs can be finished from the record alone. Absent on `mint` / `burn` and
   * on records written before targets were recorded (those are operator repairs).
   */
  collection?: string;
  filter?: Record<string, unknown>;
  path?: string;
  set?: Record<string, unknown>;
  inc?: Record<string, number>;
}

interface MoneyMoveRecord {
  genericMoneyMoveVersion?: number;
  moneyMoveBindingError?: string;
  atomicDocument?: unknown;
  legacyInterestBatch?: unknown;
  locSettlement?: unknown;
  treasuryReserveTransfer?: unknown;
  politicalMediaOrder?: unknown;
  quoteIdentity?: unknown;
  _id: string;
  kind: string;
  turn?: number;
  status: MoneyMoveStatus;
  ackRevision?: number;
  legs: MoneyMoveRecordLeg[];
  /** Added by the settlement journal in the original claim, never a second record. */
  projections?: { applied?: boolean; appliedAt?: Date | null }[];
  retryCreditLegOnGuardFailure?: boolean;
  batchIndependentDebits?: boolean;
  createdAt: Date;
  completedAt?: Date;
  error?: string;
}

/** Re-exported so existing callers keep one import for the primitive. */
export { legsNet };

export type MoneyMoveClaim =
  | {
      status: "claimed";
      legs: MoneyMoveLeg[];
      /** The record this call inserted; absent when there was nothing to move. */
      record?: MoneyMoveRecord;
    }
  | { status: "replayed" }
  | { status: "rejected"; error: string };

function valuedQuoteConflict(
  existing: MoneyMoveRecord | null,
  legs: readonly MoneyMoveLeg[],
  quoteIdentity: unknown
): boolean {
  if (!existing) return false;
  const hasValuation =
    existing.legs.some((leg) => leg.valuation) || legs.some((leg) => leg.valuation);
  if (!hasValuation) return false;
  const sameLegs =
    existing.legs.length === legs.length &&
    existing.legs.every((leg, index) => {
      const proposed = legs[index];
      return (
        proposed !== undefined &&
        leg.kind === proposed.kind &&
        leg.amount === proposed.amount &&
        isDeepStrictEqual(leg.valuation ?? null, proposed.valuation ?? null) &&
        leg.collection === proposed.collection &&
        leg.path === proposed.path &&
        isDeepStrictEqual(leg.filter ?? null, proposed.filter ?? null) &&
        isDeepStrictEqual(leg.set ?? null, proposed.set ?? null) &&
        isDeepStrictEqual(leg.inc ?? null, proposed.inc ?? null)
      );
    });
  return !sameLegs || !isDeepStrictEqual(existing.quoteIdentity ?? null, quoteIdentity ?? null);
}

function valuedQuoteConflictResult(key: string): MoneyMoveResult {
  return {
    status: "rejected",
    applied: [],
    error: `Money move ${key} already owns a different valued settlement quote.`,
  };
}

/**
 * Claim the key WITHOUT moving anything.
 *
 * Most flows should use {@link applyMoneyMove}, which claims and moves in one
 * call. This exists for the one shape that cannot: a leg whose counterparty is
 * thousands of documents with a different amount each, like paying deposit
 * interest to every saver at a bank. Turning that into one guarded `updateOne`
 * per depositor would cost a round trip per player per bank per turn, so the
 * caller keeps its `bulkWrite` and takes the two properties that actually
 * matter from here: the key is claimed before any money moves, and the legs are
 * recorded and checked to net to zero.
 *
 * Contract: a caller that gets `claimed` MUST finish with
 * {@link completeMoneyMove}, passing an error if it could not apply everything.
 * A claim that is never completed stays in the repair queue, which is the
 * correct place for a flow that stopped half way.
 */
export async function claimMoneyMove(db: Db, move: MoneyMove): Promise<MoneyMoveClaim> {
  if (move.legs.some((leg) => !Number.isFinite(leg.amount) || leg.amount < 0))
    return { status: "rejected", error: "Cash leg amount must be finite and nonnegative." };
  const valuationError = moneyMoveValuationError(move.legs);
  if (valuationError) return { status: "rejected", error: valuationError };
  if (move.legs.some((leg) => leg.kind === "asset" && !validEquityCustodyMutation(leg)))
    return {
      status: "rejected",
      error: "Equity custody must preserve shares without changing cash.",
    };
  const legs = move.legs.filter((leg) => Math.max(0, leg.amount) > 0 || leg.kind === "asset");
  if (legs.length === 0) return { status: "claimed", legs: [] };

  const net = legsNet(legs);
  if (Math.abs(net) > netTolerance(legs)) {
    // Refuse rather than move: an unbalanced move is the exact bug class this
    // module exists to make impossible, so it must never be half-written.
    return {
      status: "rejected",
      error: `Money move ${move.key} does not net to zero (net ${net}).`,
    };
  }

  const record: MoneyMoveRecord = {
    ...(move.record ?? {}),
    ...(move.quoteIdentity !== undefined ? { quoteIdentity: move.quoteIdentity } : {}),
    _id: move.key,
    kind: move.kind,
    turn: move.turn,
    status: "partial",
    ackRevision: 0,
    legs: legs.map((leg) => ({
      kind: leg.kind,
      amount: Math.max(0, leg.amount),
      ...(leg.valuation ? { valuation: leg.valuation } : {}),
      note: leg.note,
      applied: false,
      ...(leg.collection ? { collection: leg.collection } : {}),
      ...(leg.filter ? { filter: leg.filter } : {}),
      ...(leg.path ? { path: leg.path } : {}),
      ...(leg.set ? { set: leg.set } : {}),
      ...(leg.inc ? { inc: leg.inc } : {}),
    })),
    createdAt: new Date(),
  };

  if (
    boundSession(db) &&
    (await bankMoneyMovesCollection<MoneyMoveRecord>(db).findOne(
      { _id: move.key },
      { projection: { _id: 1 } }
    ))
  )
    return { status: "replayed" };
  try {
    await bankMoneyMovesCollection<MoneyMoveRecord>(db).insertOne(record);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === 11000) {
      // Duplicate key: somebody else owns this move. Never a reason to move money.
      return { status: "replayed" };
    }
    // Network, write-concern, and server failures do not prove that another
    // caller owns the key. Reporting them as replays silently drops the move.
    throw error;
  }
  return { status: "claimed", legs, record };
}

/**
 * Close a claimed move.
 *
 * `appliedLegs` is the indexes of the legs that landed, so a half-applied move
 * records WHICH half. An operator repairing it needs that; "something failed"
 * is not a repair instruction.
 */
export async function completeMoneyMove(
  db: Db,
  key: string,
  appliedLegs: number[],
  error?: string,
  status: MoneyMoveStatus = error ? "partial" : "applied"
): Promise<void> {
  const records = bankMoneyMovesCollection<MoneyMoveRecord>(db);
  // Each leg's durable target stamp is the witness. Completion only marks
  // confirmed legs; rereading and replacing the whole array can overwrite a
  // concurrent recovery stamp and costs a round trip for every fresh move.
  const appliedFields = Object.fromEntries(
    appliedLegs.map((index) => [`legs.${index}.applied`, true])
  );
  await records.updateOne(
    { _id: key, status: "partial" },
    {
      $set: {
        status,
        completedAt: new Date(),
        ...(error ? { error } : {}),
        ...appliedFields,
      },
      ...(status === "partial" ? { $inc: { ackRevision: 1 } } : { $unset: { ackRevision: "" } }),
    }
  );
}

interface MoneyMoveOptions {
  onCreditsAcknowledged?: () => void;
  /** Reuse complete pre-claim target metadata for individual legs of a fresh transfer. */
  reuseCashPreflight?: boolean;
}

/**
 * Claim the key, then move the money.
 *
 * Returns `replayed` without touching a balance when the key is already known,
 * which is what makes every caller safe to retry.
 */
export async function applyMoneyMove(
  db: Db,
  move: MoneyMove,
  options?: MoneyMoveOptions
): Promise<MoneyMoveResult> {
  const valuationError = moneyMoveValuationError(move.legs);
  const invalid = move.legs.find((leg) => {
    if (!Number.isFinite(leg.amount) || leg.amount < 0) return true;
    if (leg.kind === "asset") return !validEquityCustodyMutation(leg);
    if (leg.kind === "mint" || leg.kind === "burn" || leg.amount === 0) return false;
    return (
      !leg.collection ||
      !leg.path ||
      !leg.filter ||
      [leg.path, ...Object.keys(leg.set ?? {})].some(reservedLegPath) ||
      invalidLegInc(leg)
    );
  });
  if (valuationError) return { status: "rejected", applied: [], error: valuationError };
  if (invalid)
    return {
      status: "rejected",
      applied: [],
      error:
        "Money movement requires finite amounts, target selectors and unreserved balance fields.",
    };
  const prepared = move.legs.map((leg) => ({ ...leg }));
  const unbound = prepared.filter(
    (leg) =>
      (leg.amount > 0 || leg.kind === "asset") &&
      (leg.kind === "debit" || leg.kind === "credit" || leg.kind === "asset") &&
      !(
        typeof leg.filter?._id === "string" ||
        typeof leg.filter?._id === "number" ||
        leg.filter?._id instanceof ObjectId
      )
  );
  let bindingError: string | undefined;
  if (unbound.length) {
    // Preserve selectors such as countryId in the public API, but freeze the
    // selected document before claiming cash. Replays use the original binding
    // even if a previous write changed the caller's selector fields.
    const prior = await bankMoneyMovesCollection<MoneyMoveRecord>(db).findOne(
      {
        _id: move.key,
      },
      { projection: { _id: 1, legs: 1, quoteIdentity: 1 } }
    );
    if (prior) {
      if (valuedQuoteConflict(prior, prepared, move.quoteIdentity))
        return valuedQuoteConflictResult(move.key);
      if (move.turn !== undefined) countBankingEvent(db, move.turn, "replayedSettlements");
      return { status: "replayed", applied: [] };
    }
    for (const leg of unbound) {
      const target = await db
        .collection(leg.collection!)
        .findOne(leg.filter!, { projection: { _id: 1 } });
      if (!target) {
        bindingError = `Money move ${move.key} (${leg.note}) has no matching target.`;
        break;
      }
      leg.filter = { ...leg.filter, _id: target._id };
    }
  }
  // Delivery still checks each balance atomically against concurrent changes.
  const preflight = await preflightCashPrecisionWithTargets(db, prepared, [
    PENDING_LEG,
    LEG_REVISION,
    SETTLED_KEYS_FIELD,
  ]);
  if (!preflight.valid)
    bindingError ??= `Money move ${move.key} cannot represent its cash amount exactly enough.`;
  const readEpoch = settlementReadEpoch();
  const claim = await claimMoneyMove(db, {
    ...move,
    legs: prepared,
    record: {
      ...move.record,
      genericMoneyMoveVersion: 2,
      ...(bindingError ? { moneyMoveBindingError: bindingError } : {}),
    },
  });
  if (claim.status === "replayed") {
    const existing = await bankMoneyMovesCollection<MoneyMoveRecord>(db).findOne(
      { _id: move.key },
      { projection: { legs: 1, quoteIdentity: 1 } }
    );
    if (valuedQuoteConflict(existing, prepared, move.quoteIdentity))
      return valuedQuoteConflictResult(move.key);
    if (move.turn !== undefined) countBankingEvent(db, move.turn, "replayedSettlements");
    return { status: "replayed", applied: [] };
  }
  if (claim.status === "rejected") {
    const existing = await bankMoneyMovesCollection<MoneyMoveRecord>(db).findOne(
      { _id: move.key },
      { projection: { legs: 1, quoteIdentity: 1 } }
    );
    if (valuedQuoteConflict(existing, prepared, move.quoteIdentity))
      return valuedQuoteConflictResult(move.key);
    if (move.turn !== undefined) countBankingEvent(db, move.turn, "rejectedSettlements");
    return { status: "rejected", applied: [], error: claim.error };
  }
  if (bindingError) {
    await completeMoneyMove(db, move.key, [], bindingError, "rejected");
    return { status: "rejected", applied: [], error: bindingError };
  }
  if (claim.legs.length === 0) return { status: "applied", applied: [] };
  return executeMoneyMove(db, move.key, false, claim.record, readEpoch, preflight.rows, options);
}

/**
 * Documents a settlement touches carry the keys of the writes that landed on
 * them, so a write can be recognised as already applied from the document
 * itself. That is what closes the window between a leg landing and its stamp
 * on the record: a crash there leaves the record saying "not applied" while
 * the document says "applied", and the document wins.
 */
export const SETTLED_KEYS_FIELD = "settledKeys";
export const SETTLED_KEYS_CAP = 200;

/** The stamp one leg leaves on the document it moves money in. */
export function legStamp(key: string, index: number): string {
  return `${key}#leg${index}`;
}

/** Debits, equity custody, then credits, each group in the caller's order. */
function legOrder(legs: { kind: MoneyMoveLegKind }[]): number[] {
  return [...legs.keys()].sort((a, b) => {
    const rank = (k: number) => (legs[k].kind === "debit" ? 0 : legs[k].kind === "asset" ? 1 : 2);
    return rank(a) - rank(b) || a - b;
  });
}

/** Target evidence cannot expire until the original journal acknowledges it. */
const PENDING_LEG = "pendingMoneyMoveReceipt";
const LEG_REVISION = "moneyMoveRevision";
function reservedLegPath(path: string): boolean {
  return [PENDING_LEG, LEG_REVISION, SETTLED_KEYS_FIELD, "_id"].some(
    (reserved) => path === reserved || path.startsWith(`${reserved}.`)
  );
}
/**
 * A leg's extra counters must be finite numbers on unreserved paths that
 * neither repeat nor nest inside the balance itself, and only cash legs carry
 * them: the balance and its counters land in one write or not at all.
 */
function invalidLegInc(leg: Pick<MoneyMoveLeg, "kind" | "path" | "set" | "inc">): boolean {
  if (leg.inc === undefined) return false;
  if (leg.kind !== "credit" && leg.kind !== "debit") return true;
  const paths = Object.keys(leg.inc);
  return (
    paths.length === 0 ||
    paths.some(
      (path) =>
        !Number.isFinite(leg.inc![path]) ||
        reservedLegPath(path) ||
        path === leg.path ||
        (leg.path !== undefined &&
          (path.startsWith(`${leg.path}.`) || leg.path.startsWith(`${path}.`))) ||
        Object.keys(leg.set ?? {}).includes(path)
    )
  );
}
interface LegReceipt {
  key: string;
  index: number;
  generation: number;
  outcome: "applied" | "rejected";
  error?: string;
}
interface LegTarget {
  _id: unknown;
  settledKeys?: string[];
  pendingMoneyMoveReceipt?: LegReceipt;
  moneyMoveRevision?: number;
}

type BatchLegTarget = Omit<LegTarget, "_id"> & { _id: string | number | ObjectId };

function isBatchLegTargetId(id: unknown): id is BatchLegTarget["_id"] {
  return typeof id === "string" || typeof id === "number" || id instanceof ObjectId;
}

/** Acknowledge one immutable target outcome, then release only its own receipt. */
async function acknowledgeLeg(
  db: Db,
  collection: string,
  id: unknown,
  receipt: LegReceipt,
  deferRelease?: (release: Promise<void>) => void,
  completesCash = false
): Promise<void> {
  const records = bankMoneyMovesCollection<MoneyMoveRecord>(db);
  const path = `legs.${receipt.index}`;
  const field = receipt.outcome === "applied" ? `${path}.applied` : `${path}.refusal`;
  const acknowledged = await records.updateOne(
    {
      _id: receipt.key,
      status: "partial",
      [`${path}.collection`]: collection,
      [`${path}.filter._id`]: id,
      [`${path}.applied`]: false,
      [`${path}.refusal`]: { $exists: false },
    },
    {
      $set: {
        [field]: receipt.outcome === "applied" ? true : receipt.error,
        ...(completesCash ? { completedAt: new Date() } : {}),
      },
      $inc: { ackRevision: completesCash ? 2 : 1 },
    }
  );
  if (!acknowledged.matchedCount) {
    const saved = await records.findOne({ _id: receipt.key }, { projection: { legs: 1 } });
    const leg = saved?.legs[receipt.index];
    if (
      !leg ||
      leg.collection !== collection ||
      !isDeepStrictEqual(leg.filter?._id, id) ||
      (receipt.outcome === "applied" ? !leg.applied : leg.refusal !== receipt.error)
    )
      throw new Error("Money movement target outcome requires journal reconciliation");
  }
  const release = db
    .collection<LegTarget>(collection)
    .updateOne({ _id: id, [PENDING_LEG]: receipt } as Filter<LegTarget>, {
      $unset: { [PENDING_LEG]: "" },
    })
    .then(() => undefined);
  if (deferRelease) deferRelease(release);
  else await release;
}

/**
 * Read the target generation BEFORE reading the journal. If another worker
 * acknowledges and releases delivery after that read, its generation change
 * defeats our cash CAS. If it finished before that read, the fresh journal
 * already records the outcome. A bounded history is never the sole witness.
 */
async function applyLeg(
  db: Db,
  key: string,
  i: number,
  leg: MoneyMoveRecordLeg,
  acknowledgedLegs: Set<number>,
  readSnapshot?: { record: MoneyMoveRecord; epoch?: number; rows?: PreflightTargetRows },
  deferRelease?: (release: Promise<void>) => void,
  waitForRelease?: Promise<PromiseSettledResult<void>[]>,
  completesCash = false
): Promise<string | null> {
  const records = bankMoneyMovesCollection<MoneyMoveRecord>(db);
  const path = `legs.${i}`;
  if (!leg.collection || (leg.kind !== "asset" && !leg.path) || leg.filter?._id === undefined)
    return `Leg ${i} of ${key} requires a stable target id; reconcile by hand.`;
  if (leg.kind === "asset" && !validEquityCustodyMutation(leg))
    return `Leg ${i} of ${key} is not a valid equity custody update.`;
  if ([...(leg.path ? [leg.path] : []), ...Object.keys(leg.set ?? {})].some(reservedLegPath))
    return `Leg ${i} of ${key} attempts to change reserved settlement metadata.`;
  if (invalidLegInc(leg)) return `Leg ${i} of ${key} carries invalid extra counters.`;

  const target = db.collection<LegTarget>(leg.collection);
  const id = { _id: leg.filter._id } as Filter<LegTarget>;
  const stamp = legStamp(key, i);
  // bounded-cas-retry(maxAttempts=5): Retry competing account generations.
  for (let attempt = 0; attempt < 5; attempt++) {
    const cached =
      attempt === 0
        ? settlementTargetSnapshot<LegTarget>(db, "cash", leg.collection, leg.filter._id)
        : undefined;
    // Precision reads precede the claim, so their generations also fence a racing resume.
    const precisionRow =
      attempt === 0 && !cached && isBatchLegTargetId(leg.filter._id)
        ? readSnapshot?.rows?.get(leg.collection)?.get(cashTargetKey(leg.filter._id))
        : undefined;
    // A prior owner may already have released a pending receipt during the claim.
    const preflight = precisionRow?.pendingMoneyMoveReceipt ? undefined : precisionRow;
    const current =
      cached?.value ??
      preflight ??
      (await target.findOne(id, {
        projection: { [PENDING_LEG]: 1, [LEG_REVISION]: 1, settledKeys: 1 },
      }));
    // Read only this leg. A cached target must predate the journal snapshot so
    // a racing delivery consumes the generation the cash write would use.
    const useRecord =
      readSnapshot &&
      readSnapshot.record.genericMoneyMoveVersion === 2 &&
      (preflight ||
        (cached && readSnapshot.epoch !== undefined && cached.epoch <= readSnapshot.epoch));
    const record = useRecord
      ? readSnapshot.record
      : await records.findOne(
          { _id: key },
          {
            projection: {
              status: 1,
              genericMoneyMoveVersion: 1,
              retryCreditLegOnGuardFailure: 1,
              legs: { $slice: [i, 1] },
            },
          }
        );
    // The driver projects one leg; the in-memory double can return the full array.
    const saved = record ? (record.legs.length === 1 ? record.legs[0] : record.legs[i]) : undefined;
    const status = record?.status;
    const version = record?.genericMoneyMoveVersion;
    const retryCredit = record?.retryCreditLegOnGuardFailure;
    if (!saved) return `Leg ${i} of ${key} is missing from its journal.`;
    const receipt = current?.pendingMoneyMoveReceipt;
    if (receipt) {
      // A completed cash leg may belong to a command outside this queue page.
      // Help acknowledge that exact leg, so older waiters cannot starve it.
      const ownReceipt = receipt.key === key && receipt.index === i;
      const cashDone = completesCash && ownReceipt && receipt.outcome === "applied";
      await acknowledgeLeg(db, leg.collection, leg.filter._id, receipt, undefined, cashDone);
      forgetSettlementTarget(db, "cash", leg.collection, leg.filter._id);
      if (ownReceipt) {
        if (receipt.outcome === "rejected") return receipt.error!;
        acknowledgedLegs.add(i);
        return null;
      }
      continue;
    }
    if (saved.applied) {
      acknowledgedLegs.add(i);
      return null;
    }
    if (version === 2 && current?.settledKeys?.includes(stamp)) return null;
    if (saved.refusal) {
      if (leg.kind !== "credit" || retryCredit !== true || status !== "partial")
        return saved.refusal;
      await records.updateOne(
        {
          _id: key,
          status: "partial",
          [`${path}.applied`]: false,
          [`${path}.refusal`]: saved.refusal,
        },
        { $unset: { [`${path}.refusal`]: "" }, $inc: { ackRevision: 1 } }
      );
      continue;
    }
    if (status !== "partial") return `Money move ${key} is already ${status}.`;
    if (!current) return `Leg ${i} of ${key} has no target; reconciliation is required.`;
    if (version !== 2) {
      if (current.settledKeys?.includes(stamp)) {
        await records.updateOne(
          { _id: key, status: "partial" },
          { $set: { [`${path}.applied`]: true }, $inc: { ackRevision: 1 } }
        );
        acknowledgedLegs.add(i);
        return null;
      }
      return `Legacy leg ${i} of ${key} has no surviving delivery proof; reconcile by hand.`;
    }
    const revision = current.moneyMoveRevision ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER)
      return `Leg ${i} of ${key} has an invalid target generation.`;
    const guard = {
      ...id,
      [LEG_REVISION]: current.moneyMoveRevision ?? { $exists: false },
      [PENDING_LEG]: { $exists: false },
    };
    const amount = Math.max(0, leg.amount);
    const delivered: LegReceipt = { key, index: i, generation: revision + 1, outcome: "applied" };
    forgetSettlementTarget(db, "cash", leg.collection, leg.filter._id);
    const write = await target.updateOne(
      {
        $and: [
          leg.filter,
          guard,
          ...(leg.kind === "asset"
            ? []
            : [representedCashDelta(leg.path!, leg.kind === "debit" ? -amount : amount)]),
          ...(leg.kind === "debit" ? [{ [leg.path!]: { $gte: amount } }] : []),
        ],
      } as Filter<LegTarget>,
      {
        $inc: {
          ...(leg.kind === "asset" ? {} : { [leg.path!]: leg.kind === "debit" ? -amount : amount }),
          ...leg.inc,
          [LEG_REVISION]: 1,
        },
        $set: { updatedAt: new Date(), ...leg.set, [PENDING_LEG]: delivered },
        $push: { settledKeys: { $each: [stamp], $slice: -SETTLED_KEYS_CAP } },
      }
    );
    if (write.matchedCount) {
      for (const outcome of (await waitForRelease) ?? [])
        if (outcome.status === "rejected") throw outcome.reason;
      await acknowledgeLeg(
        db,
        leg.collection,
        leg.filter._id,
        delivered,
        deferRelease,
        completesCash
      );
      acknowledgedLegs.add(i);
      if (!deferRelease)
        rememberSettlementTarget(db, "cash", leg.collection, leg.filter._id, {
          _id: leg.filter._id,
          moneyMoveRevision: delivered.generation,
          settledKeys: [...(current.settledKeys ?? []), stamp].slice(-SETTLED_KEYS_CAP),
        });
      return null;
    }
    // Refusal competes on the same unconsumed generation as delivery. A late
    // worker cannot reject cash that another worker has already delivered.
    const refused: LegReceipt = {
      key,
      index: i,
      generation: revision + 1,
      outcome: "rejected",
      error: `Leg ${i} of ${key} (${leg.note}) did not apply: the balance moved, the guard failed, or the amount cannot change the stored balance finitely.`,
    };
    const stopped = await target.updateOne(guard, {
      $inc: { [LEG_REVISION]: 1 },
      $set: { [PENDING_LEG]: refused },
    });
    if (stopped.matchedCount) {
      for (const outcome of (await waitForRelease) ?? [])
        if (outcome.status === "rejected") throw outcome.reason;
      await acknowledgeLeg(db, leg.collection, leg.filter._id, refused);
      return refused.error!;
    }
  }
  return `Leg ${i} of ${key} changed during delivery; retry this command.`;
}

/** Below this many eligible credit legs a move keeps the per-leg path. */
export const BATCHED_CREDIT_MIN_LEGS = 2;

interface BatchDelivery {
  collection: string;
  targets: Collection<BatchLegTarget> | null;
  delivered: Set<number>;
  receipts: Map<number, LegReceipt>;
}

/**
 * Deliver a run of independent cash legs in fixed round trips instead of
 * five per leg. Every write is the one {@link applyLeg} would make: the same
 * revision CAS, the same pending receipt and settled-key stamp, acknowledged
 * the same way. Only the round trips are shared. Targets are read before the
 * journal, as in applyLeg. A leg this pass cannot confirm (guard miss,
 * contended or repeated target, pending receipt) is left untouched for the
 * per-leg path, which finishes it from the receipts exactly as it would after
 * a crash. Returns the indices it delivered.
 */
async function deliverCashLegsInBatch(
  db: Db,
  key: string,
  indices: number[],
  legs: MoneyMoveRecordLeg[],
  kind: "debit" | "credit",
  claimedRecord?: MoneyMoveRecord,
  preflightRows?: PreflightTargetRows
): Promise<BatchDelivery> {
  const delivered = new Set<number>();
  const receipts = new Map<number, LegReceipt>();
  // Only batch the next collection run. Finish its fallback legs before
  // touching another collection, so an earlier refusal still stops the move.
  const collection = legs[indices[0]]?.collection;
  const targets = collection ? db.collection<BatchLegTarget>(collection) : null;
  const result = () => ({ collection: collection ?? "", targets, delivered, receipts });
  const group = new Map<number, BatchLegTarget["_id"]>();
  const targetKey = (leg: MoneyMoveRecordLeg) =>
    `${leg.collection}\u0000${String(leg.filter?._id)}`;
  const seen = new Set(
    legs
      .slice(0, indices[0])
      .filter((leg) => leg.kind === kind)
      .map(targetKey)
  );
  for (const i of indices) {
    const leg = legs[i];
    const id = leg.filter?._id;
    // Mint and burn touch no document, so one between two cash legs does not
    // end the run. The caller still marks it, in order, from the journal loop.
    if (leg.kind === "mint" || leg.kind === "burn") continue;
    if (
      leg.kind !== kind ||
      !leg.collection ||
      leg.collection !== collection ||
      !leg.path ||
      !isBatchLegTargetId(id) ||
      leg.refusal
    )
      break;
    if ([leg.path, ...Object.keys(leg.set ?? {})].some(reservedLegPath) || invalidLegInc(leg))
      break;
    if (seen.has(targetKey(leg))) break;
    seen.add(targetKey(leg));
    group.set(i, id);
  }
  if (!targets || !collection) return result();
  if (group.size < BATCHED_CREDIT_MIN_LEGS) return result();

  const ids = [...group.values()];
  const cached = preflightRows?.get(collection);
  const rows =
    cached && ids.every((id) => cached.has(cashTargetKey(id)))
      ? [...cached.values()]
      : await targets
          .find(
            { _id: { $in: ids } },
            {
              projection: { [PENDING_LEG]: 1, [LEG_REVISION]: 1 },
            }
          )
          .toArray();
  const rowsById = new Map<string, BatchLegTarget[]>();
  for (const row of rows) {
    const idKey = `${typeof row._id}:${String(row._id)}`;
    const bucket = rowsById.get(idKey);
    if (bucket) bucket.push(row);
    else rowsById.set(idKey, [row]);
  }
  const current = new Map<number, BatchLegTarget>();
  for (const [i, targetId] of group) {
    const bucket = rowsById.get(`${typeof targetId}:${String(targetId)}`);
    const row = bucket?.find((r) => isDeepStrictEqual(r._id, targetId));
    if (row) current.set(i, row);
  }
  const records = bankMoneyMovesCollection<MoneyMoveRecord>(db);
  // The batch only needs each leg's applied/refusal mark. Projecting those
  // two subfields keeps array positions and count without decoding every
  // leg's selector, valuation and note on a large payout.
  const record =
    claimedRecord ??
    (await records.findOne(
      { _id: key },
      {
        projection: {
          status: 1,
          genericMoneyMoveVersion: 1,
          "legs.applied": 1,
          "legs.refusal": 1,
        },
      }
    ));
  if (record?.status !== "partial" || record.genericMoneyMoveVersion !== 2) return result();

  const writes = [];
  for (const i of group.keys()) {
    const saved = record.legs[i];
    const target = current.get(i);
    if (!saved || saved.applied || saved.refusal || !target || target.pendingMoneyMoveReceipt)
      continue;
    const revision = target.moneyMoveRevision ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER)
      continue;
    const leg = legs[i];
    const receipt: LegReceipt = { key, index: i, generation: revision + 1, outcome: "applied" };
    receipts.set(i, receipt);
    writes.push({
      updateOne: {
        filter: {
          $and: [
            leg.filter,
            {
              _id: leg.filter!._id,
              [LEG_REVISION]: target.moneyMoveRevision ?? { $exists: false },
              [PENDING_LEG]: { $exists: false },
            },
            representedCashDelta(leg.path!, (kind === "debit" ? -1 : 1) * Math.max(0, leg.amount)),
            ...(kind === "debit" ? [{ [leg.path!]: { $gte: Math.max(0, leg.amount) } }] : []),
          ],
        } as Filter<BatchLegTarget>,
        update: {
          $inc: {
            [leg.path!]: (kind === "debit" ? -1 : 1) * Math.max(0, leg.amount),
            ...leg.inc,
            [LEG_REVISION]: 1,
          },
          $set: { updatedAt: new Date(), ...leg.set, [PENDING_LEG]: receipt },
          $push: { settledKeys: { $each: [legStamp(key, i)], $slice: -SETTLED_KEYS_CAP } },
        },
      },
    });
  }
  if (!writes.length) return result();
  const batchLanes = writes.length > 2000 ? 12 : 8;
  const writeChunks: (typeof writes)[] = [];
  const writeChunkSize = Math.max(100, Math.min(500, Math.ceil(writes.length / batchLanes)));
  for (let start = 0; start < writes.length; start += writeChunkSize)
    writeChunks.push(writes.slice(start, start + writeChunkSize));
  let allModified = true;
  await runInLanes(writeChunks, batchLanes, async (batch) => {
    const written = await targets.bulkWrite(batch, { ordered: false });
    if (written.modifiedCount !== batch.length) allModified = false;
  });

  // Which writes landed: the target now carries exactly our receipt.
  const landed = allModified
    ? []
    : await targets
        .find(
          {
            _id: { $in: [...receipts.keys()].map((i) => group.get(i)!) },
            [`${PENDING_LEG}.key`]: key,
          },
          { projection: { [PENDING_LEG]: 1 } }
        )
        .toArray();
  if (allModified) for (const i of receipts.keys()) delivered.add(i);
  for (const row of landed) {
    const receipt = row.pendingMoneyMoveReceipt;
    if (receipt && receipts.get(receipt.index)?.generation === receipt.generation)
      delivered.add(receipt.index);
  }
  return result();
}

async function acknowledgeBatchedDeliveries(
  db: Db,
  key: string,
  legs: MoneyMoveRecordLeg[],
  batches: readonly BatchDelivery[],
  deferUnsets = false,
  journalRecord?: MoneyMoveRecord,
  remainingCashAcks?: number
): Promise<{ delivered: Set<number>; unsets?: Promise<void> }> {
  const delivered = new Set(batches.flatMap((batch) => [...batch.delivered]));
  if (!delivered.size) return { delivered };
  const records = bankMoneyMovesCollection<MoneyMoveRecord>(db);

  // Acknowledge in the journal with one write. If anything moved underneath
  // (another worker acknowledged a leg first), fall back to the per-leg
  // acknowledgement, which verifies each outcome before releasing it.
  const record =
    journalRecord ??
    (await records.findOne({ _id: key }, { projection: { status: 1, ackRevision: 1, legs: 1 } }));
  const completesCash = delivered.size === remainingCashAcks;
  const ackRevision = completesCash ? 2 : 1;
  const set: Record<string, boolean | Date> = completesCash ? { completedAt: new Date() } : {};
  let valid = record?.status === "partial" && Number.isSafeInteger(record.ackRevision);
  for (const batch of batches) {
    for (const i of batch.delivered) {
      const saved = record?.legs[i];
      if (
        !saved ||
        saved.collection !== batch.collection ||
        !isDeepStrictEqual(saved.filter?._id, legs[i].filter?._id) ||
        saved.applied ||
        saved.refusal
      )
        valid = false;
      set[`legs.${i}.applied`] = true;
    }
  }
  const acknowledged = valid
    ? await records.updateOne(
        { _id: key, status: "partial", ackRevision: record!.ackRevision },
        { $set: set, $inc: { ackRevision } }
      )
    : { matchedCount: 0 };
  if (!acknowledged.matchedCount) {
    let remaining = delivered.size;
    for (const batch of batches)
      for (const i of batch.delivered)
        await acknowledgeLeg(
          db,
          batch.collection,
          legs[i].filter!._id,
          batch.receipts.get(i)!,
          undefined,
          completesCash && --remaining === 0
        );
  } else if (record) {
    record.ackRevision = record.ackRevision! + ackRevision;
    for (const i of delivered) record.legs[i].applied = true;
  }
  const unsets = Promise.all(
    batches.map(async (batch) => {
      if (!batch.delivered.size || !batch.targets) return;
      const targets = batch.targets;
      const unsets = [...batch.delivered].map((i) => ({
        updateOne: {
          filter: {
            _id: legs[i].filter!._id,
            [PENDING_LEG]: batch.receipts.get(i),
          } as Filter<BatchLegTarget>,
          update: { $unset: { [PENDING_LEG]: "" as const } },
        },
      }));
      const unsetChunks: (typeof unsets)[] = [];
      const unsetChunkSize = Math.max(100, Math.min(500, Math.ceil(unsets.length / 8)));
      for (let start = 0; start < unsets.length; start += unsetChunkSize)
        unsetChunks.push(unsets.slice(start, start + unsetChunkSize));
      await runInLanes(unsetChunks, 8, async (chunk) => {
        await targets.bulkWrite(chunk, { ordered: false });
      });
    })
  ).then(() => undefined);
  if (!deferUnsets) await unsets;
  return { delivered, ...(deferUnsets ? { unsets } : {}) };
}

/** Net participant cash has no same-document or non-cash leg dependencies. */
function independentDebitTargets(record: MoneyMoveRecord): boolean {
  if (record.batchIndependentDebits !== true) return false;
  const seen = new Map<string, MoneyMoveRecordLeg>();
  for (const leg of record.legs) {
    // Mint and burn touch no document: they cannot collide with a cash leg.
    if (leg.kind === "mint" || leg.kind === "burn") continue;
    if (
      (leg.kind !== "debit" && leg.kind !== "credit") ||
      !leg.collection ||
      !leg.path ||
      leg.filter?._id === undefined
    )
      return false;
    const id = leg.filter._id;
    if (!(
      typeof id === "string" ||
      (typeof id === "number" && Number.isFinite(id)) ||
      id instanceof ObjectId
    ))
      return false;
    const key = `${leg.collection}\u0000${String(id)}`;
    const previous = seen.get(key);
    if (
      previous &&
      !(
        record.kind === "producer-economy" &&
        leg.collection === "corporations" &&
        leg.kind === "debit" &&
        leg.path === "operatingReserveBalance" &&
        !leg.inc &&
        !leg.set &&
        previous.kind === "debit" &&
        previous.path === "liquidCapital" &&
        !previous.inc &&
        !previous.set
      )
    )
      return false;
    // The batch builder stops at the first repeated document. Keeping the
    // reserve legs last lets ordinary producer debits retain their bulk path.
    seen.set(key, leg);
  }
  return true;
}

/** Finish from the original journal, without reinterpreting terminal outcomes. */
export async function resumeMoneyMove(db: Db, key: string): Promise<MoneyMoveResult> {
  return executeMoneyMove(db, key, true);
}

async function executeMoneyMove(
  db: Db,
  key: string,
  resuming: boolean,
  claimed?: MoneyMoveRecord,
  claimedReadEpoch?: number,
  preflightRows?: PreflightTargetRows,
  options?: MoneyMoveOptions
): Promise<MoneyMoveResult> {
  const records = bankMoneyMovesCollection<MoneyMoveRecord>(db);
  const readEpoch = claimed ? claimedReadEpoch : settlementReadEpoch();
  // Fresh claims carry their frozen record. Recovery loads cash-leg metadata;
  // projection delivery owns its separate plan and generation checks.
  const record =
    claimed ??
    (await records.findOne(
      { _id: key },
      {
        projection: {
          kind: 1,
          turn: 1,
          status: 1,
          ackRevision: 1,
          legs: 1,
          genericMoneyMoveVersion: 1,
          moneyMoveBindingError: 1,
          batchIndependentDebits: 1,
          atomicDocument: 1,
          legacyInterestBatch: 1,
          locSettlement: 1,
          treasuryReserveTransfer: 1,
        },
      }
    ));
  if (!record) return { status: "rejected", applied: [], error: `no money move ${key}` };
  if (
    record.atomicDocument ||
    record.legacyInterestBatch ||
    record.locSettlement ||
    record.treasuryReserveTransfer
  )
    return {
      status: "rejected",
      applied: [],
      error: "Atomic document settlement requires journal recovery",
    };
  // An operator may have reconciled an older record whose individual leg
  // acknowledgements are incomplete. Its terminal disposition is authoritative.
  if (record.status === "applied")
    return {
      status: "applied",
      applied: record.legs.flatMap((leg, i) => (leg.applied ? [i] : [])),
    };
  if (record.moneyMoveBindingError) {
    await completeMoneyMove(db, key, [], record.moneyMoveBindingError, "rejected");
    return { status: "rejected", applied: [], error: record.moneyMoveBindingError };
  }
  let failure: string | undefined;
  const order = legOrder(record.legs);
  // Credits remain last. Debits batch only for an explicit, independently
  // validated net-cash move; a failed debit still stops every credit.
  const independentDebits = independentDebitTargets(record);
  const individualPreflightRows =
    !resuming && claimed ? individualCashPreflightRows(preflightRows) : undefined;
  let batched = new Set<number>();
  let batchThrough = -1;
  const bookkeeping = new Set<number>();
  const acknowledgedLegs = new Set<number>();
  const pendingProjections = record.projections?.some((p) => !p.applied && !p.appliedAt);
  const remainingCashAcks = () =>
    !resuming && pendingProjections ? record.legs.length - acknowledgedLegs.size : undefined;
  let batchJournalRecord: MoneyMoveRecord | undefined = record;
  const pendingUnsets: Promise<PromiseSettledResult<void>[]>[] = [];
  const deferRelease = (release: Promise<void>) =>
    pendingUnsets.push(Promise.allSettled([release]));
  let previousRelease: (typeof pendingUnsets)[number] | undefined;
  const deferLegRelease = (release: Promise<void>) => {
    deferRelease(release);
    previousRelease = pendingUnsets.at(-1);
  };
  const targetKey = (leg: MoneyMoveRecordLeg) =>
    `${leg.collection}:${cashTargetKey(leg.filter?._id)}`;
  const lastUseByTarget = new Map(
    order.map((index, position) => [targetKey(record.legs[index]), position])
  );
  // The precision rows predate the fresh claim even outside a phase snapshot.
  // Limit that shortcut to distinct targets. Recovery and retries read live proof.
  const legSnapshot =
    readEpoch !== undefined ||
    (options?.reuseCashPreflight &&
      individualPreflightRows &&
      lastUseByTarget.size === order.length)
      ? { record, epoch: readEpoch, rows: individualPreflightRows }
      : undefined;
  const canOverlapUnsets = !resuming && !boundSession(db);
  const allCreditsDoneAt = (endPos: number) =>
    !resuming &&
    !pendingProjections &&
    order
      .slice(0, endPos + 1)
      .every(
        (idx) =>
          record.legs[idx].kind === "mint" ||
          record.legs[idx].kind === "burn" ||
          acknowledgedLegs.has(idx)
      ) &&
    order
      .slice(endPos + 1)
      .every((idx) => record.legs[idx].kind === "mint" || record.legs[idx].kind === "burn");
  try {
    for (let n = 0; n < order.length; n++) {
      const i = order[n];
      const leg = record.legs[i];
      if (record.genericMoneyMoveVersion !== 2 && leg.applied) continue;
      if (record.status === "rejected" && !leg.applied && !leg.refusal) continue;
      if (
        (leg.kind === "credit" || (leg.kind === "debit" && independentDebits)) &&
        n > batchThrough &&
        !leg.applied &&
        !leg.refusal &&
        record.status === "partial" &&
        record.genericMoneyMoveVersion === 2
      ) {
        const cashKind = leg.kind;
        const byCollection = new Map<string, number[]>();
        let phaseEnd = n - 1;
        while (phaseEnd + 1 < order.length) {
          const index = order[phaseEnd + 1];
          const next = record.legs[index];
          if (next.kind !== "mint" && next.kind !== "burn" && next.kind !== leg.kind) break;
          phaseEnd++;
          if (next.kind !== leg.kind || !next.collection) continue;
          const group = byCollection.get(next.collection) ?? [];
          group.push(index);
          byCollection.set(next.collection, group);
        }
        const overlap =
          independentDebits &&
          [...byCollection.keys()].every(
            (collection) =>
              collection === "corporations" || collection === "producerEconomyAccounts"
          );
        if (overlap) {
          const batches = await Promise.all(
            [...byCollection.values()].map((indices) =>
              deliverCashLegsInBatch(
                db,
                key,
                indices,
                record.legs,
                cashKind,
                resuming ? undefined : claimed,
                preflightRows
              )
            )
          );
          const acknowledged = await acknowledgeBatchedDeliveries(
            db,
            key,
            record.legs,
            batches,
            independentDebits && cashKind === "debit",
            batchJournalRecord,
            remainingCashAcks()
          );
          batched = acknowledged.delivered;
          if (acknowledged.unsets) deferRelease(acknowledged.unsets);
          for (const index of batched) acknowledgedLegs.add(index);
          batchThrough = phaseEnd;
          if (
            options?.onCreditsAcknowledged &&
            cashKind === "credit" &&
            allCreditsDoneAt(batchThrough)
          )
            options.onCreditsAcknowledged();
        } else {
          const batch = await deliverCashLegsInBatch(
            db,
            key,
            order.slice(n),
            record.legs,
            leg.kind,
            resuming ? undefined : claimed,
            preflightRows
          );
          const acknowledged = await acknowledgeBatchedDeliveries(
            db,
            key,
            record.legs,
            [batch],
            independentDebits && leg.kind === "debit",
            batchJournalRecord,
            remainingCashAcks()
          );
          batched = acknowledged.delivered;
          if (acknowledged.unsets) deferRelease(acknowledged.unsets);
          for (const index of batched) acknowledgedLegs.add(index);
          batchThrough = n;
          while (batchThrough + 1 < order.length) {
            const next = record.legs[order[batchThrough + 1]];
            if (
              next.kind !== "mint" &&
              next.kind !== "burn" &&
              (next.kind !== leg.kind || next.collection !== leg.collection)
            )
              break;
            batchThrough++;
          }
          if (
            options?.onCreditsAcknowledged &&
            leg.kind === "credit" &&
            allCreditsDoneAt(batchThrough)
          )
            options.onCreditsAcknowledged();
        }
      }
      if (batched.has(i)) continue;
      if (leg.kind === "mint" || leg.kind === "burn") {
        // Mint and burn touch no document: their only effect is the journal
        // mark, which the completion write below records. A crash before it
        // re-reaches this leg on resume and marks it then.
        if (record.status === "partial") bookkeeping.add(i);
        continue;
      }
      const mayDefer =
        canOverlapUnsets && n + 1 < order.length && lastUseByTarget.get(targetKey(leg)) === n;
      const failed = await applyLeg(
        db,
        key,
        i,
        leg,
        acknowledgedLegs,
        legSnapshot,
        mayDefer ? deferLegRelease : undefined,
        previousRelease,
        remainingCashAcks() === 1
      );
      batchJournalRecord = undefined;
      if (failed) {
        failure = failed;
        break;
      }
    }
  } finally {
    const releases = await Promise.all(pendingUnsets);
    for (const outcome of releases.flat()) if (outcome.status === "rejected") throw outcome.reason;
  }
  if (
    !resuming &&
    !failure &&
    record.legs.every((_, index) => bookkeeping.has(index) || acknowledgedLegs.has(index))
  ) {
    if (!pendingProjections || bookkeeping.size > 0)
      await completeMoneyMove(
        db,
        key,
        [...bookkeeping],
        undefined,
        pendingProjections ? "partial" : "applied"
      );
    return { status: "applied", applied: record.legs.map((_, index) => index) };
  }
  // Reconciliation needs only which legs landed and whether projections remain.
  const latest = await records.findOne(
    { _id: key },
    {
      projection: {
        status: 1,
        error: 1,
        "legs.applied": 1,
        "legs.refusal": 1,
        "projections.applied": 1,
        "projections.appliedAt": 1,
      },
    }
  );
  if (!latest) throw new Error(`Money move ${key} disappeared during recovery`);
  const applied = latest.legs.flatMap((leg, i) =>
    leg.applied || (bookkeeping.has(i) && latest.status === "partial") ? [i] : []
  );
  const refusal = latest.legs.find((leg) => leg.refusal)?.refusal;
  const status =
    latest.status === "rejected"
      ? "rejected"
      : applied.length === latest.legs.length
        ? "applied"
        : refusal && applied.length === 0
          ? "rejected"
          : "partial";
  const latestPendingProjections = latest.projections?.some((p) => !p.applied && !p.appliedAt);
  await completeMoneyMove(
    db,
    key,
    applied.filter((index) => !acknowledgedLegs.has(index) && !record.legs[index]?.applied),
    status === "applied" ? undefined : (refusal ?? failure),
    status === "applied" && latestPendingProjections ? "partial" : status
  );
  if (record.turn !== undefined && (resuming || status !== "applied"))
    countBankingEvent(
      db,
      record.turn,
      status === "applied"
        ? "resumedSettlements"
        : status === "rejected"
          ? "rejectedSettlements"
          : "partialSettlements"
    );
  return {
    status,
    applied,
    error: status === "applied" ? undefined : (refusal ?? failure ?? latest.error),
  };
}

export interface MoneyMoveRepairRow {
  key: string;
  kind: string;
  turn?: number;
  /** Legs that landed, in a move that did not finish. */
  appliedLegs: { amount: number; note: string; kind: MoneyMoveLegKind }[];
  /** Legs that did not land. These are the hole. */
  outstandingLegs: { amount: number; note: string; kind: MoneyMoveLegKind }[];
  error?: string;
}

/**
 * Everything that started and did not finish.
 *
 * A repair path is not optional on a database with no transactions: without one
 * a half-applied move is invisible, and invisible holes are what put the whole
 * subsystem behind a kill switch. Read-only on purpose. Finishing a move needs
 * a human to look at which legs landed, and the record says exactly that.
 */
export async function listUnfinishedMoneyMoves(
  db: Db,
  options: { kind?: string; limit?: number } = {}
): Promise<MoneyMoveRepairRow[]> {
  const rows = await bankMoneyMovesCollection<MoneyMoveRecord>(db)
    .find({ status: "partial", ...(options.kind ? { kind: options.kind } : {}) })
    .sort({ createdAt: 1 })
    .limit(Math.max(1, options.limit ?? 100))
    .toArray();

  return rows.map((row) => ({
    key: row._id,
    kind: row.kind,
    turn: row.turn,
    appliedLegs: row.legs
      .filter((l) => l.applied)
      .map(({ amount, note, kind }) => ({ amount, note, kind })),
    outstandingLegs: row.legs
      .filter((l) => !l.applied)
      .map(({ amount, note, kind }) => ({ amount, note, kind })),
    error: row.error,
  }));
}

/**
 * Mark a repaired move done. The only write an operator tool needs.
 *
 * Does not move money: whoever repaired it moved the money. This closes the
 * record so the queue means what it says.
 */
export async function closeMoneyMove(db: Db, key: string, note: string): Promise<boolean> {
  const res = await bankMoneyMovesCollection<MoneyMoveRecord>(db).updateOne(
    { _id: key, status: "partial" },
    {
      $set: { status: "applied", completedAt: new Date(), error: `repaired: ${note}` },
      $unset: { ackRevision: "" },
    }
  );
  return res.matchedCount === 1;
}

/** Deterministic key for a per-turn, per-bank flow. */
export function turnMoveKey(kind: string, bankId: string, turn: number): string {
  return `${kind}:${bankId}:${turn}`;
}
