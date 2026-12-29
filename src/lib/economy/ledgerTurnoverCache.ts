import type { Db } from "mongodb";
import type { LedgerTurnoverRow } from "./economicVitalSigns";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { decodeLedgerTurnoverSnapshots } from "@/lib/db/sectorSnapshot";
import {
  type LedgerTurnoverByTurnDoc,
  type CompletedLedgerTurn,
  ledgerTurnoverByTurnCollection,
} from "@/lib/db/repositories/ledgerTurnoverByTurn";
import { logger } from "@/lib/observability/logger";

/**
 * Per-turn, per-account primary-leg turnover for completed turns, so the
 * 48-turn window is a sum of small cached rows instead of a re-aggregation of
 * every ledger entry in it. On the live world the window holds ~1.4M entries
 * (~560 MB), and re-reading them every turn took ~4.3 s and churned the
 * database cache. Runtime collection, wiped with the world: rows are keyed by
 * turn number, which restarts on reset.
 */
export const LEDGER_TURNOVER_BY_TURN_COLLECTION = "ledgerTurnoverByTurn";

/**
 * Turns this close to the snapshot are always aggregated live. A turn's ledger
 * entries are written during that turn and, rarely, just after it; caching only
 * turns at least this far back keeps every late write in the total.
 */
export const LEDGER_TURNOVER_LIVE_TURNS = 2;

function sealedTurns(windowStart: number, turn: number) {
  const liveFrom = Math.max(windowStart, turn - LEDGER_TURNOVER_LIVE_TURNS + 1);
  const completedTurns: number[] = [];
  for (let t = windowStart; t < liveFrom; t++) completedTurns.push(t);
  return completedTurns;
}

/** Start the sealed history only. No live entries, cache writes or cleanup
 * until the reporting phase actually runs. A failed prefetch retries there. */
export function prefetchLedgerHistory(db: Db, windowStart: number, turn: number) {
  const turns = sealedTurns(windowStart, turn);
  if (!turns.length) return undefined;
  const read = readCompletedTurns(db, turns).catch(() => undefined);
  return { db, windowStart, turn, read };
}

export async function loadLedgerTurnoverAndCount(
  db: Db,
  windowStart: number,
  turn: number,
  history?: ReturnType<typeof prefetchLedgerHistory>
): Promise<{
  ledgerTurnover: LedgerTurnoverRow[];
  ledgerEntryCount: number;
}> {
  const liveFrom = Math.max(windowStart, turn - LEDGER_TURNOVER_LIVE_TURNS + 1);
  const ledger = ledgerEntriesCollection(db);
  const liveMatch = { turn: { $gte: liveFrom, $lte: turn } };
  const [live, liveCount, completed] = await Promise.all([
    ledger
      .aggregate<{ _id: string; turnover: number }>(
        [
          { $match: liveMatch },
          { $unwind: "$legs" },
          { $match: { "legs.role": "primary" } },
          { $group: { _id: "$legs.account", turnover: { $sum: { $abs: "$legs.anchorAmount" } } } },
        ],
        { batchSize: 10_000 }
      )
      .toArray(),
    ledger.countDocuments(liveMatch),
    loadCompletedTurns(
      db,
      sealedTurns(windowStart, turn),
      windowStart,
      history?.db === db && history.turn === turn && history.windowStart === windowStart
        ? history.read
        : undefined
    ),
  ]);

  const totals = new Map<string, number>();
  const add = (account: string, turnover: number) =>
    totals.set(account, (totals.get(account) ?? 0) + turnover);
  for (const doc of completed) {
    if ("accounts" in doc) {
      for (const row of doc.accounts) add(row.account, row.turnover);
    } else {
      for (let i = 0; i < doc.accountCount; i++) add(doc.names[i], doc.amounts[i]);
    }
  }
  for (const row of live) add(row._id, row.turnover);
  return {
    ledgerTurnover: [...totals].map(([account, turnover]) => ({ account, turnover })),
    ledgerEntryCount: completed.reduce((count, row) => count + (row.entryCount ?? 0), liveCount),
  };
}

function aggregateCompletedTurns(db: Db, missing: number[]) {
  if (!missing.length) return Promise.resolve([]);
  const primary = { $eq: ["$legs.role", "primary"] };
  const firstLeg = { $eq: [{ $ifNull: ["$legIndex", 0] }, 0] };
  return ledgerEntriesCollection(db)
    .aggregate<{
      _id: { turn: number; account: string; primary: boolean };
      turnover: number;
      entryCount: number;
    }>(
      [
        { $match: { turn: { $in: missing } } },
        {
          $unwind: {
            path: "$legs",
            includeArrayIndex: "legIndex",
            preserveNullAndEmptyArrays: true,
          },
        },
        // Count each entry once, even when it has no primary leg.
        { $match: { $or: [{ "legs.role": "primary" }, { legIndex: 0 }, { legIndex: null }] } },
        {
          $group: {
            _id: { turn: "$turn", account: { $cond: [primary, "$legs.account", null] }, primary },
            turnover: { $sum: { $cond: [primary, { $abs: "$legs.anchorAmount" }, 0] } },
            entryCount: { $sum: { $cond: [firstLeg, 1, 0] } },
          },
        },
      ],
      { batchSize: 10_000 }
    )
    .toArray();
}

async function readCompletedTurns(db: Db, turns: number[]) {
  const cache = ledgerTurnoverByTurnCollection<LedgerTurnoverByTurnDoc>(db);
  // Only sealed turns can be filled here. Start their aggregation while
  // the account columns are in transit, keeping the live window separate.
  const earlyRead = cache
    .find({ _id: { $in: turns } }, { projection: { entryCount: 1 } })
    .toArray()
    // The small projection is optional. On failure use the full rows below.
    .catch(() => undefined)
    .then(async (headers) => {
      if (!headers) return undefined;
      const counted = new Set(
        headers.filter((doc) => typeof doc.entryCount === "number").map((doc) => doc._id)
      );
      const predicted = turns.filter((t) => !counted.has(t));
      return { predicted, prefetched: await aggregateCompletedTurns(db, predicted) };
    });
  // The full window contains hundreds of thousands of small subdocuments.
  // Read two aligned columns in stored order so addition rounds as before.
  const cachedRows = cache
    .find<Buffer>(
      { _id: { $in: turns } },
      {
        raw: true,
        projection: {
          entryCount: 1,
          computedAt: 1,
          names: "$accounts.account",
          amounts: "$accounts.turnover",
          accountCount: { $size: "$accounts" },
        },
      }
    )
    .toArray()
    .then(decodeLedgerTurnoverSnapshots);
  const [rows, lookup] = await Promise.allSettled([cachedRows, earlyRead]);
  if (rows.status === "rejected") throw rows.reason;
  if (lookup.status === "rejected") throw lookup.reason;
  return { cached: rows.value, early: lookup.value };
}

async function loadCompletedTurns(
  db: Db,
  turns: number[],
  windowStart: number,
  pending?: Promise<Awaited<ReturnType<typeof readCompletedTurns>> | undefined>
): Promise<CompletedLedgerTurn[]> {
  if (turns.length === 0) return [];
  const cache = ledgerTurnoverByTurnCollection<LedgerTurnoverByTurnDoc>(db);
  const { cached, early } = (await pending) ?? (await readCompletedTurns(db, turns));
  for (const doc of cached) {
    // A dotted projection skips absent fields. Never pair shifted values.
    if (
      !("accounts" in doc) &&
      (doc.names.length !== doc.accountCount || doc.amounts.length !== doc.accountCount)
    )
      throw new Error(`Incomplete ledger turnover accounts at turn ${doc._id}`);
  }
  const byTurn = new Map(cached.map((doc) => [doc._id, doc]));
  const missing = turns.filter((t) => typeof byTurn.get(t)?.entryCount !== "number");
  if (missing.length === 0) return cached;

  // The full rows are authoritative if a concurrent backfill changed the window.
  const rows =
    early &&
    early.predicted.length === missing.length &&
    missing.every((t, i) => t === early.predicted[i])
      ? early.prefetched
      : await aggregateCompletedTurns(db, missing);

  const computedAt = new Date();
  const completed = new Map(
    missing.map((t) => {
      const prior = byTurn.get(t);
      const doc = {
        _id: t,
        // Only legacy rows missing a count need to be written back.
        accounts: !prior
          ? []
          : "accounts" in prior
            ? prior.accounts
            : prior.names.map((account, i) => ({ account, turnover: prior.amounts[i] })),
        entryCount: 0,
        computedAt: prior?.computedAt ?? computedAt,
      };
      return [t, doc] as const;
    })
  );
  for (const row of rows) {
    const doc = completed.get(row._id.turn);
    if (!doc) continue;
    doc.entryCount += row.entryCount;
    if (row._id.primary && !byTurn.has(doc._id)) {
      doc.accounts.push({ account: row._id.account, turnover: row.turnover });
    }
  }

  for (const [t, doc] of completed) byTurn.set(t, doc);
  try {
    await cache.bulkWrite(
      [...completed.values()].map((doc) => ({
        replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
      })),
      { ordered: false }
    );
    await cache.deleteMany({ _id: { $lt: windowStart } });
  } catch (error) {
    logger.warn("economicVitalSigns", "ledger turnover cache write failed", { error: error });
  }
  return [...byTurn.values()];
}

export async function loadLedgerTurnover(
  db: Db,
  windowStart: number,
  turn: number
): Promise<LedgerTurnoverRow[]> {
  return (await loadLedgerTurnoverAndCount(db, windowStart, turn)).ledgerTurnover;
}
