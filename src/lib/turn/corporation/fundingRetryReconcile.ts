/** Retry handling for producer funding moves an earlier attempt of the same turn applied. */
import type { Db } from "mongodb";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  applyMoneyMove,
  resumeMoneyMove,
  type MoneyMove,
  type MoneyMoveLeg,
} from "@/lib/banking/moneyMove";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";

type RecordedLeg = Pick<
  MoneyMoveLeg,
  "kind" | "amount" | "valuation" | "collection" | "filter" | "path"
> & { applied?: boolean };
type CorrectionLeg = RecordedLeg & { refusal?: string };

interface CorrectionRecord {
  _id: string;
  kind: string;
  turn?: number;
  status: string;
  genericMoneyMoveVersion?: number;
  ackRevision?: number;
  legs: CorrectionLeg[];
  projections?: unknown[];
}

const walletKey = (leg: { collection?: string; filter?: Record<string, unknown>; path?: string }) =>
  `${leg.collection}|${JSON.stringify(leg.filter ?? null)}|${leg.path}`;

/**
 * Amends refused `(debit, burn)` pairs out of a partial retry correction so the remaining
 * pairs can complete, or marks an all-refused unapplied correction `rejected`.
 */
async function completeRefusedFundingCorrection(
  db: Db,
  key: string
): Promise<"amended" | "rejected" | null> {
  const journal = bankMoneyMovesCollection<CorrectionRecord>(db);
  const record = await journal.findOne({ _id: key });
  if (
    !record ||
    record.status !== "partial" ||
    record.genericMoneyMoveVersion !== 2 ||
    record.projections?.length ||
    !record.kind.endsWith("_retry_correction") ||
    !Number.isSafeInteger(record.ackRevision) ||
    record.legs.length === 0 ||
    record.legs.length % 2 !== 0
  )
    return null;

  const refusedIndices = new Set<number>();
  const kept: CorrectionLeg[] = [];
  const dropped: {
    collection?: string;
    filter?: Record<string, unknown>;
    path?: string;
    amount: number;
    refusal: string;
  }[] = [];
  const pairGuards: Record<string, unknown> = {};

  for (let i = 0; i < record.legs.length; i += 2) {
    const a = record.legs[i];
    const b = record.legs[i + 1];
    const validPair =
      ((a.kind === "mint" && b.kind === "credit") || (a.kind === "debit" && b.kind === "burn")) &&
      Math.abs(a.amount - b.amount) <= Math.max(1e-6, a.amount * 1e-9) &&
      isDeepStrictEqual(a.valuation ?? null, b.valuation ?? null);
    if (!validPair) return null;

    if (a.kind === "debit" && !a.applied && a.refusal) {
      if (b.applied) return null;
      refusedIndices.add(i);
      pairGuards[`legs.${i}.applied`] = false;
      pairGuards[`legs.${i}.refusal`] = a.refusal;
      pairGuards[`legs.${i + 1}.applied`] = false;
      dropped.push({
        collection: a.collection,
        filter: a.filter,
        path: a.path,
        amount: a.amount,
        refusal: a.refusal,
      });
    } else {
      kept.push(a, b);
    }
  }

  if (refusedIndices.size === 0) return null;

  const filter = {
    _id: key,
    status: "partial",
    ackRevision: record.ackRevision,
    ...pairGuards,
  };

  if (kept.length > 0) {
    const amended = await journal.updateOne(filter, {
      $set: { legs: kept },
      $inc: { ackRevision: 1 },
      $push: { supersededDebits: { $each: dropped } },
      $unset: { error: "" },
    } as never);
    return amended.matchedCount === 1 ? "amended" : null;
  }

  if (record.legs.some((leg) => leg.applied)) return null;
  const closed = await journal.updateOne(filter, {
    $set: { status: "rejected", completedAt: new Date() },
    $push: { supersededDebits: { $each: dropped } },
    $unset: { ackRevision: "" },
  } as never);
  return closed.matchedCount === 1 ? "rejected" : null;
}

async function finishPartialCorrection(db: Db, key: string, maxPasses: number): Promise<boolean> {
  // Acknowledge any pending receipts before amending legs so leg indices stay aligned.
  let result = await resumeMoneyMove(db, key);
  for (let pass = 0; pass < maxPasses && result.status === "partial"; pass++) {
    const outcome = await completeRefusedFundingCorrection(db, key);
    if (outcome === "rejected") return true;
    if (outcome !== "amended") return false;
    result = await resumeMoneyMove(db, key);
  }
  return result.status === "applied" || result.status === "rejected";
}

/** Freeze float payouts once claimed, including payouts absent from a new plan. */
export async function recoverFloatPayoutMoves(
  db: Db,
  worldEpoch: string,
  turn: number,
  planned: MoneyMove[]
) {
  const prefix = `producer-float-household:${worldEpoch}:${turn}:`;
  const journal = await bankMoneyMovesCollection<{
    _id: string;
    kind: string;
    legs: MoneyMoveLeg[];
    producerBatchMoveKeys?: string[];
  }>(db)
    .find(
      { _id: { $gte: prefix, $lt: prefix + "\uFFFF" } },
      { projection: { kind: 1, legs: 1, producerBatchMoveKeys: 1 } }
    )
    .toArray();
  const claimed = new Set(
    journal.flatMap((record) => record.producerBatchMoveKeys ?? [record._id])
  );
  return {
    resumed: journal.map((record) => ({
      key: record._id,
      kind: record.kind,
      turn,
      legs: record.legs,
    })),
    fresh: planned.filter((move) => !claimed.has(move.key)),
  };
}

/** True when this one-time household opening move already landed for the world. */
export async function householdOpeningAlreadyApplied(db: Db, move: MoneyMove): Promise<boolean> {
  if (move.kind !== "producer_household_opening") return false;
  const original = await bankMoneyMovesCollection<{ _id: string; kind: string; status: string }>(
    db
  ).findOne({ _id: move.key }, { projection: { kind: 1, status: 1 } });
  return original?.status === "applied" && original.kind === move.kind;
}

/**
 * Brings an already-applied mint-and-credit funding batch to the amounts this attempt computed.
 * Only for moves made of mint and credit legs (funding), whose recorded record is applied for
 * the same turn and kind. The difference per wallet against the original record plus every
 * earlier correction is minted and credited, or debited and burned, under a key derived from
 * the target amounts, so the same retry replays and a later retry corrects from the right base.
 * Returns false when the move is not that shape, leaving the caller's rejection in place.
 */
export async function reconcileAppliedFunding(db: Db, move: MoneyMove): Promise<boolean> {
  if (move.turn === undefined || !move.legs.every((l) => l.kind === "mint" || l.kind === "credit"))
    return false;
  const records = bankMoneyMovesCollection<{
    _id: string;
    kind: string;
    turn?: number;
    status: string;
    legs: RecordedLeg[];
  }>(db);
  const original = await records.findOne({ _id: move.key });
  if (
    !original ||
    original.status !== "applied" ||
    original.kind !== move.kind ||
    original.turn !== move.turn
  )
    return false;
  const prefix = `${move.key}:reconcile:`;
  let corrections = await records.find({ _id: { $gte: prefix, $lt: `${prefix}\uffff` } }).toArray();
  let recoveredPartial = false;
  for (const c of corrections) {
    if (c.status !== "partial") continue;
    if (c.kind !== `${move.kind}_retry_correction` || c.turn !== move.turn) return false;
    const finished = await finishPartialCorrection(db, c._id, Math.ceil(c.legs.length / 2) + 1);
    if (!finished) return false;
    recoveredPartial = true;
  }
  if (recoveredPartial) {
    corrections = await records.find({ _id: { $gte: prefix, $lt: `${prefix}\uffff` } }).toArray();
  }
  if (corrections.some((c) => c.status !== "applied" && c.status !== "rejected")) return false;
  const held = new Map<string, number>();
  const add = (leg: RecordedLeg, sign: number) => {
    if (leg.kind !== "credit" && leg.kind !== "debit") return;
    const k = walletKey(leg);
    held.set(k, (held.get(k) ?? 0) + sign * (leg.kind === "credit" ? 1 : -1) * leg.amount);
  };
  for (const leg of original.legs) add(leg, 1);
  for (const c of corrections) {
    if (c.status !== "applied") continue;
    for (const leg of c.legs) add(leg, 1);
  }
  const target = new Map<string, MoneyMoveLeg>();
  const want = new Map<string, number>();
  for (const leg of move.legs) {
    if (leg.kind !== "credit") continue;
    const k = walletKey(leg);
    target.set(k, leg);
    want.set(k, (want.get(k) ?? 0) + leg.amount);
  }
  const deltas: { delta: number; base: MoneyMoveLeg }[] = [];
  const downwardAccountIds: string[] = [];
  for (const k of new Set([...held.keys(), ...want.keys()])) {
    const delta = (want.get(k) ?? 0) - (held.get(k) ?? 0);
    if (Math.abs(delta) < 1e-6) continue;
    const base =
      target.get(k) ??
      ([...original.legs, ...corrections.flatMap((c) => c.legs)].find(
        (l) => (l.kind === "credit" || l.kind === "debit") && walletKey(l) === k
      ) as MoneyMoveLeg | undefined);
    if (!base?.collection || !base.filter || !base.path) return false;
    deltas.push({ delta, base });
    if (
      delta < 0 &&
      base.collection === "producerEconomyAccounts" &&
      base.path === "cash" &&
      typeof base.filter._id === "string"
    ) {
      downwardAccountIds.push(base.filter._id);
    }
  }
  const cashByAccountId = new Map<string, number>();
  if (downwardAccountIds.length > 0) {
    const accounts = await producerEconomyAccountsCollection<{ _id: string; cash?: number }>(db)
      .find({ _id: { $in: downwardAccountIds } }, { projection: { cash: 1 } })
      .toArray();
    for (const row of accounts) {
      cashByAccountId.set(row._id, Number.isFinite(row.cash) ? Math.max(0, row.cash!) : 0);
    }
  }
  const legs: MoneyMoveLeg[] = [];
  for (const { delta, base } of deltas) {
    const where = { collection: base.collection!, filter: base.filter!, path: base.path! };
    if (delta > 0) {
      legs.push(
        {
          kind: "mint",
          amount: delta,
          valuation: base.valuation,
          note: "retry correction: funding raised to this attempt's amount",
        } as MoneyMoveLeg,
        {
          kind: "credit",
          amount: delta,
          valuation: base.valuation,
          ...where,
          note: "retry correction",
        } as MoneyMoveLeg
      );
      continue;
    }
    let reclaim = -delta;
    if (
      base.collection === "producerEconomyAccounts" &&
      base.path === "cash" &&
      typeof base.filter?._id === "string"
    ) {
      const available = cashByAccountId.get(base.filter._id) ?? 0;
      reclaim = Math.min(reclaim, available);
    }
    if (reclaim < 1e-6) continue;
    legs.push(
      {
        kind: "debit",
        amount: reclaim,
        valuation: base.valuation,
        ...where,
        note: "retry correction",
      } as MoneyMoveLeg,
      {
        kind: "burn",
        amount: reclaim,
        valuation: base.valuation,
        note: "retry correction: funding lowered to this attempt's amount",
      } as MoneyMoveLeg
    );
  }
  if (legs.length === 0) return true;
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        prior: corrections.map((c) => c._id).sort(),
        legs: legs.map((l) => [l.kind, walletKey(l), l.amount]),
      })
    )
    .digest("hex")
    .slice(0, 16);
  const correction: MoneyMove = {
    key: `${prefix}${digest}`,
    kind: `${move.kind}_retry_correction`,
    turn: move.turn,
    legs,
    record: { batchIndependentDebits: true, correctsKey: move.key },
  };
  let result = await applyMoneyMove(db, correction);
  if (result.status === "replayed") result = await resumeMoneyMove(db, correction.key);
  if (result.status === "partial")
    return finishPartialCorrection(db, correction.key, Math.ceil(legs.length / 2) + 1);
  return result.status === "applied" || result.status === "replayed";
}
