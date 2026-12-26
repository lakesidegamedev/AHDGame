import { actionAuditLogCollection } from "@/lib/db/repositories/actionAuditLog";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";
import { ObjectId, type Db, type Document } from "mongodb";
import { loadTxThresholds, emitTxBulk, type TxInput } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { taxablePlayerIncome } from "@/lib/budget/rules/incomeTaxTiers";
import type { FinancialTxLogEntry, TxThresholds } from "@/lib/db/types/financialTxLog";
import type { Bond, Character } from "@/lib/db/types";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";

import type { CurrencyCode } from "@/lib/constants/currencies";

import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { bondHistoryCollection } from "@/lib/db/repositories/bondHistory";
import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { deferAfterTurn } from "./deferredTurnWork";
import { runWithLedgerTurn } from "@/lib/ledger/ledgerTurn";

// Tx log entry accumulators (resolved to names + emitted after all phases).
// `charId` carries the holder id in string form for batched name lookup;
// `isImperial` routes the lookup to the imperialCharacters collection so
// imperial bond holders don't end up with a blank subjectName.
export type PartialTxEntry = Omit<
  FinancialTxLogEntry,
  "_id" | "expiresAt" | "flagged" | "subjectName"
> & { charId?: string; isImperial?: boolean };

/** Key of the bondHistory index that answers the per-bond maximum from the index alone. */
export const BOND_HISTORY_INTEREST_INDEX_KEY = { bondId: 1, totalInterestPaid: -1 } as const;

/**
 * Largest `totalInterestPaid` recorded for each bond, the base each new history
 * row accumulates onto.
 *
 * A `$group`/`$max` over bondHistory scans every row ever written. Sorting on
 * `{ bondId, totalInterestPaid: -1 }` and taking `$first` lets the hinted index
 * answer with a DISTINCT_SCAN reading one key per bond; `$sort` descending
 * treats null/missing the same as `$max` does. A world without the index rejects
 * the hint with BadValue, falling back to the `$max` pipeline, so the answer is
 * index-independent.
 */
export async function loadPriorBondInterest(
  db: Db,
  bondIds: ObjectId[],
  beforeTurn?: number,
  settledOnly = false,
  cadence = 1
): Promise<Array<{ _id: ObjectId; maxInterest: number }>> {
  if (bondIds.length === 0) return [];
  const collection = bondHistoryCollection<Document>(db);
  const results: Array<{ _id: ObjectId; maxInterest: number }> = [];
  let remainingIds = bondIds;
  // Fast path: every settled bond history row uses deterministic _id
  // `bond-history:${bondId}:${turn}` and stores cumulative settled interest,
  // so looking up the prior snapshot by primary key avoids scanning the full
  // bondHistory table for active bonds. Missing cadence rows probe the prior
  // turn before the aggregate handles newly issued or resumed bonds.
  if (settledOnly && beforeTurn !== undefined && beforeTurn > 0) {
    const probe = async (priorTurn: number) => {
      if (priorTurn < 0 || remainingIds.length === 0) return;
      const rows = await bondHistoryCollection<{
        _id: string;
        bondId?: ObjectId;
        totalInterestPaid?: number;
      }>(db)
        .find(
          {
            _id: { $in: remainingIds.map((id) => `bond-history:${id}:${priorTurn}`) },
            interestPaidSource: "settlement",
          },
          { projection: { bondId: 1, totalInterestPaid: 1 } }
        )
        .toArray();
      const found = new Set<string>();
      for (const row of rows) {
        if (!row.bondId) continue;
        results.push({ _id: row.bondId, maxInterest: row.totalInterestPaid ?? 0 });
        found.add(row.bondId.toString());
      }
      remainingIds = remainingIds.filter((id) => !found.has(id.toString()));
    };
    await probe(beforeTurn - cadence);
    if (cadence !== 1) await probe(beforeTurn - 1);
    if (remainingIds.length === 0) return results;
  }
  const match = {
    $match: {
      bondId: { $in: remainingIds },
      ...(beforeTurn === undefined ? {} : { turn: { $lt: beforeTurn } }),
      ...(settledOnly ? { interestPaidSource: "settlement" } : {}),
    },
  };
  let fallbackRows: Array<{ _id: ObjectId; maxInterest: number }>;
  try {
    fallbackRows = await collection
      .aggregate<{ _id: ObjectId; maxInterest: number }>(
        [
          match,
          { $sort: { ...BOND_HISTORY_INTEREST_INDEX_KEY } },
          { $group: { _id: "$bondId", maxInterest: { $first: "$totalInterestPaid" } } },
        ],
        { hint: { ...BOND_HISTORY_INTEREST_INDEX_KEY } }
      )
      .toArray();
  } catch (error) {
    if ((error as { codeName?: string } | null)?.codeName !== "BadValue") throw error;
    fallbackRows = await collection
      .aggregate<{ _id: ObjectId; maxInterest: number }>([
        match,
        { $group: { _id: "$bondId", maxInterest: { $max: "$totalInterestPaid" } } },
      ])
      .toArray();
  }
  return results.length > 0 ? [...results, ...fallbackRows] : fallbackRows;
}

/**
 * Phase 7: Snapshot bond price history. Returns the number of history
 * snapshots written (the count of still-active bonds after price updates).
 */
export async function snapshotBondHistory(args: {
  db: Db;
  activeBonds: Bond[];
  priceByBondId?: ReadonlyMap<string, number>;
  paidInterestAnchorByBond?: ReadonlyMap<string, number>;
  fxByCurrency: Map<CurrencyCode, number>;
  turn: number;
  now: Date;
  cadence?: number;
}): Promise<number> {
  const { db, turn, now } = args;
  const updatedBonds = args.activeBonds;

  // A bond issued after the previous cadence turn has no prior snapshot.
  // Avoid the fallback scan for those bonds when snapshots are sparse.
  const cadence = args.cadence ?? 1;
  const bondsWithPriorTurns = updatedBonds.filter(
    (bond) =>
      bond.issuedAtTurn !== turn && !(cadence > 1 && turn > 2 && bond.issuedAtTurn > turn - cadence)
  );
  // Calculate cumulative interest paid per bond from existing history
  const existingHistory = await loadPriorBondInterest(
    db,
    bondsWithPriorTurns.map((b) => b._id as ObjectId),
    turn,
    true,
    cadence
  );
  const prevInterestMap = new Map(existingHistory.map((h) => [h._id.toString(), h.maxInterest]));

  if (updatedBonds.length > 0) {
    const historyDocs = updatedBonds.map((bond) => {
      const turnInterestAnchor = args.paidInterestAnchorByBond?.get(String(bond._id)) ?? 0;
      const prevInterest = prevInterestMap.get(bond._id.toString()) ?? 0;

      return {
        bondId: bond._id,
        turn,
        marketPrice: args.priceByBondId?.get(bond._id.toString()) ?? bond.marketPrice,
        interestPaidSource: "settlement",
        totalInterestPaid: Math.round((prevInterest + turnInterestAnchor) * 100) / 100,
        createdAt: now,
      };
    });
    const docs = historyDocs.map((doc) => ({
      _id: `bond-history:${doc.bondId}:${doc.turn}`,
      ...doc,
    }));
    try {
      await bondHistoryCollection<Document & { _id: string }>(db).insertMany(docs, {
        ordered: false,
      });
    } catch (error) {
      const writeErrors = (error as { writeErrors?: Array<{ code?: number }> }).writeErrors;
      if (writeErrors?.length) {
        if (writeErrors.some((writeError) => writeError.code !== 11000)) throw error;
      } else if ((error as { code?: number }).code !== 11000) {
        throw error;
      }
    }
  }

  return updatedBonds.length;
}

export async function prepareBondTurnLedger(db: Db, bonds: readonly Bond[]) {
  const imperialIds = new Map<string, ObjectId>();
  for (const bond of bonds)
    for (const holder of bond.holders)
      if (holder.imperialCharacterId)
        imperialIds.set(String(holder.imperialCharacterId), holder.imperialCharacterId);

  const [thresholds, turnLengthMinutes, imperialNames] = await Promise.all([
    loadTxThresholds(db),
    loadTurnLengthMinutes(db),
    imperialIds.size
      ? imperialCharactersCollection(db)
          .find({ _id: { $in: [...imperialIds.values()] } })
          .project<Pick<ImperialCharacter, "_id" | "name">>({ _id: 1, name: 1 })
          .toArray()
      : [],
  ]);
  const imperialNameById = new Map<string, string>([...imperialIds.keys()].map((id) => [id, ""]));
  for (const row of imperialNames) imperialNameById.set(String(row._id), row.name);
  return { thresholds, turnLengthMinutes, imperialNameById };
}

/**
 * Emit bond_coupon / bond_maturity for character holders + gov_coupon_payment.
 */
export async function emitBondTurnLedger(args: {
  db: Db;
  txBondEntries: PartialTxEntry[];
  govCouponByCountry: Map<string, { total: number; currency: CurrencyCode }>;
  fxByCurrency: ReadonlyMap<CurrencyCode, number>;
  turn: number;
  now: Date;
  prepared?: ReturnType<typeof prepareBondTurnLedger>;
  corpNameById?: ReadonlyMap<string, string>;
  charNameById?: ReadonlyMap<string, string>;
  fundNameById?: ReadonlyMap<string, string>;
}): Promise<void> {
  const { db, txBondEntries, govCouponByCountry, turn, now } = args;
  if (txBondEntries.length > 0 || govCouponByCountry.size > 0) {
    const prepared = await args.prepared;
    // Resolve names. Imperial holders live in imperialCharacters, regulars in
    // characters; pre-fix the resolver only queried `characters`, so imperial
    // bond_coupon/bond_maturity rows shipped with subjectName="" and rendered
    // blank in the admin ledger.
    const regularCharIds = [
      ...new Set(
        txBondEntries
          .filter((e) => e.subjectType === "character" && !e.isImperial)
          .map((e) => e.charId)
          .filter(Boolean)
      ),
    ].filter((id) => !args.charNameById?.has(id!));
    const imperialCharIds = [
      ...new Set(
        txBondEntries
          .filter((e) => e.subjectType === "character" && e.isImperial)
          .map((e) => e.charId)
          .filter(Boolean)
      ),
    ].filter((id) => !prepared?.imperialNameById.has(id!));
    const corpSubjectIds = [
      ...new Set(
        txBondEntries
          .filter((e) => e.subjectType === "corporation" && e.subjectId)
          .map((e) => e.subjectId!.toString())
      ),
    ].filter((id) => !args.corpNameById?.has(id));
    const fundSubjectIds = [
      ...new Set(
        txBondEntries
          .filter((e) => e.subjectType === "fund" && e.subjectId)
          .map((e) => e.subjectId!.toString())
      ),
    ].filter((id) => !args.fundNameById?.has(id));
    const [
      thresholds,
      turnLengthMinutes,
      regularNameDocs,
      imperialNameDocs,
      corpNameDocs,
      fundNameDocs,
    ] = await Promise.all([
      prepared?.thresholds ?? loadTxThresholds(db),
      prepared?.turnLengthMinutes ?? loadTurnLengthMinutes(db),
      regularCharIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: regularCharIds.map((id) => new ObjectId(id!)) } })
            .project({ _id: 1, name: 1 })
            .toArray()
        : Promise.resolve([] as Pick<Character, "_id" | "name">[]),
      imperialCharIds.length > 0
        ? imperialCharactersCollection(db)
            .find({ _id: { $in: imperialCharIds.map((id) => new ObjectId(id!)) } })
            .project({ _id: 1, name: 1 })
            .toArray()
        : Promise.resolve([] as Pick<ImperialCharacter, "_id" | "name">[]),
      corpSubjectIds.length > 0
        ? corporationsCollection(db)
            .find({ _id: { $in: corpSubjectIds.map((id) => new ObjectId(id)) } })
            .project({ _id: 1, name: 1 })
            .toArray()
        : [],
      fundSubjectIds.length > 0
        ? indexFundsCollection<Document>(db)
            .find({ _id: { $in: fundSubjectIds.map((id) => new ObjectId(id)) } })
            .project({ _id: 1, name: 1 })
            .toArray()
        : [],
    ]);
    const regularNameById = new Map(
      regularNameDocs.map((c) => [c._id.toString(), c.name as string])
    );
    for (const [id, name] of args.charNameById ?? []) regularNameById.set(id, name);
    const imperialNameById = new Map(prepared?.imperialNameById);
    for (const row of imperialNameDocs) imperialNameById.set(String(row._id), row.name);

    const corpNameById = new Map(corpNameDocs.map((c) => [c._id.toString(), c.name as string]));
    for (const [id, name] of args.corpNameById ?? []) corpNameById.set(id, name);

    const fundNameById = new Map(
      fundNameDocs.map((f) => [f._id.toString(), (f.name ?? "") as string])
    );
    for (const [id, name] of args.fundNameById ?? []) fundNameById.set(id, name);

    const resolvedCharEntries = txBondEntries.map(({ charId, isImperial, ...rest }) => ({
      ...rest,
      subjectName:
        rest.subjectType === "fund"
          ? (fundNameById.get(rest.subjectId?.toString() ?? "") ?? "")
          : rest.subjectType === "corporation"
            ? (corpNameById.get(rest.subjectId?.toString() ?? "") ?? "")
            : rest.subjectType === "government"
              ? // Government rows derive their name from countryId: same shape as
                // the gov_coupon_payment rows built below.
                `${rest.countryId ?? ""} Government`
              : isImperial
                ? (imperialNameById.get(charId ?? "") ?? "")
                : (regularNameById.get(charId ?? "") ?? ""),
    }));

    const govEntries = [...govCouponByCountry.entries()].map(([cid, { total, currency }]) => ({
      type: "gov_coupon_payment" as const,
      turn,
      createdAt: now,
      subjectType: "government" as const,
      countryId: cid,
      subjectName: `${cid} Government`,
      amount: -total,
      currencyCode: currency,
      // Holder-service telemetry; the treasury owner accrues debt-service cash.
      meta: { treasuryCashMovement: false },
    }));

    const rows: TxInput[] = [...resolvedCharEntries, ...govEntries];
    const immediate = rows.filter(isTaxableBondIncome);
    const deferred = rows.filter((entry) => !isTaxableBondIncome(entry));
    await withTurnValueSettlement(db, "bond-financial-log", turn, async (txDb) => {
      if (immediate.length)
        await emitTxBulk(txDb, immediate, thresholds, {
          ratesByCurrency: args.fxByCurrency,
          turnLengthMinutes,
        });
      await stageTurnFinancialLog(txDb, {
        source: "bond",
        turn,
        entries: deferred,
        thresholds,
        turnLengthMinutes,
        rates: [...args.fxByCurrency],
      });
      return true;
    });
  } else {
    await withTurnValueSettlement(db, "bond-financial-log", turn, async () => true);
  }
}

function isTaxableBondIncome(entry: TxInput): boolean {
  return entry.subjectType === "character" && taxablePlayerIncome(entry.type);
}

type TurnFinancialLog = {
  source: "bond" | "fund";
  turn: number;
  entries: TxInput[];
  thresholds: TxThresholds;
  turnLengthMinutes: number;
  rates?: [string, number][];
  financialDocs?: Document[];
  auditDocs?: Document[];
};

type PendingFinancialLog = Omit<TurnFinancialLog, "source"> & {
  _id: string;
  kind: "deferred-turn-financial-log";
  status: "deferred";
  source: TurnFinancialLog["source"];
  createdAt: Date;
};

/** Queue report rows in the same commit as their settlement proof. */
export async function stageTurnFinancialLog(db: Db, log: TurnFinancialLog): Promise<void> {
  const { entries, financialDocs = [], auditDocs = [], ...metadata } = log;
  const length = Math.max(entries.length, financialDocs.length, auditDocs.length);
  if (!length) return;
  const group = new ObjectId().toHexString();
  const createdAt = new Date();
  const chunks = Array.from({ length: Math.ceil(length / 500) }, (_, index) => {
    const start = index * 500;
    const end = start + 500;
    return {
      ...metadata,
      _id: `turn-financial-log:${group}:${String(index).padStart(6, "0")}`,
      kind: "deferred-turn-financial-log" as const,
      status: "deferred" as const,
      createdAt,
      entries: entries.slice(start, end),
      ...(financialDocs.length ? { financialDocs: financialDocs.slice(start, end) } : {}),
      ...(auditDocs.length ? { auditDocs: auditDocs.slice(start, end) } : {}),
    };
  });
  await bankMoneyMovesCollection<PendingFinancialLog>(db).insertMany(chunks);
}

/** A failed drain leaves its durable queue rows for the next turn. */
export function deferTurnFinancialLog(db: Db, source: TurnFinancialLog["source"], turn: number) {
  deferAfterTurn(`${source}Turn.financialLog`, () => flushTurnFinancialLog(db, source, turn));
}

export async function flushTurnFinancialLog(
  db: Db,
  source: TurnFinancialLog["source"],
  turn: number
): Promise<void> {
  const pending = await bankMoneyMovesCollection<PendingFinancialLog>(db)
    .find({ kind: "deferred-turn-financial-log", status: "deferred", source, turn: { $lte: turn } })
    .sort({ turn: 1, _id: 1 })
    .toArray();
  const groups = new Map<string, PendingFinancialLog[]>();
  for (const row of pending) {
    const group = row._id.slice(0, row._id.lastIndexOf(":"));
    const chunks = groups.get(group) ?? [];
    chunks.push(row);
    groups.set(group, chunks);
  }
  for (const [sourceKey, chunks] of groups) {
    const [first] = chunks;
    const ids = chunks.map((row) => row._id);
    await withTurnValueSettlement(
      db,
      "deferred-financial-log",
      first.turn,
      async (tx) =>
        runWithLedgerTurn(first.turn, async () => {
          const removed = await bankMoneyMovesCollection<PendingFinancialLog>(tx).deleteMany({
            _id: { $in: ids },
          });
          if (removed.deletedCount === 0) return false;
          if (removed.deletedCount !== ids.length)
            throw new Error("Deferred financial log group changed");
          const financialDocs = chunks.flatMap((row) => row.financialDocs ?? []);
          const auditDocs = chunks.flatMap((row) => row.auditDocs ?? []);
          if (financialDocs.length)
            await financialTxLogCollection<Document>(tx).insertMany(financialDocs);
          if (auditDocs.length) await actionAuditLogCollection<Document>(tx).insertMany(auditDocs);
          await emitTxBulk(
            tx,
            chunks.flatMap((row) => row.entries),
            first.thresholds,
            {
              ratesByCurrency: first.rates ? new Map(first.rates) : undefined,
              turnLengthMinutes: first.turnLengthMinutes,
            }
          );
          return true;
        }),
      { sourceKey }
    );
  }
}
