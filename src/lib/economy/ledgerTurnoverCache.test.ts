import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  LEDGER_TURNOVER_BY_TURN_COLLECTION,
  LEDGER_TURNOVER_LIVE_TURNS,
  loadLedgerTurnover,
  loadLedgerTurnoverAndCount,
  prefetchLedgerHistory,
} from "./ledgerTurnoverCache";

const ACCOUNTS = ["corp:a:cash", "corp:b:cash", "treasury:US", "household:US"];

function entry(turn: number, i: number) {
  const account = ACCOUNTS[(turn + i) % ACCOUNTS.length]!;
  const amount = ((turn * 7 + i * 13) % 50) + 1;
  return {
    _id: new ObjectId(),
    turn,
    legs: [
      { role: "primary", account, anchorAmount: -amount },
      { role: "counter", account: "system", anchorAmount: amount },
      { role: "primary", account: ACCOUNTS[i % ACCOUNTS.length], anchorAmount: amount / 2 },
    ],
  };
}

function seed(turns: number[]): InMemoryDb {
  const memory = createInMemoryDb();
  memory.seed(
    "ledgerEntries",
    turns.flatMap((turn) => Array.from({ length: 5 }, (_, i) => entry(turn, i)))
  );
  const ledger = memory.collection("ledgerEntries");
  const aggregate = ledger.aggregate.bind(ledger);
  vi.spyOn(ledger, "aggregate").mockImplementation((pipeline = []) => {
    const unwind = pipeline[1]?.$unwind;
    if (typeof unwind !== "object" || unwind === null) return aggregate(pipeline);
    // The test database only implements the string form of $unwind.
    const expanded = createInMemoryDb();
    const rows = ledger.runPipeline(pipeline.slice(0, 1));
    expanded.seed(
      "ledgerEntries",
      rows.flatMap((row): Record<string, unknown>[] => {
        const legs = row.legs as unknown[] | undefined;
        return legs?.length
          ? legs.map((leg, legIndex) => ({ ...row, legs: leg, legIndex }))
          : [{ ...row, legs: null, legIndex: null }];
      })
    );
    return expanded.collection("ledgerEntries").aggregate(pipeline.slice(2));
  });
  return memory;
}

/** The pre-cache definition: one aggregation over the whole window. */
function direct(memory: InMemoryDb, windowStart: number, turn: number) {
  const totals = new Map<string, number>();
  for (const doc of memory.collection("ledgerEntries").docs) {
    const t = doc.turn as number;
    if (t < windowStart || t > turn) continue;
    for (const leg of doc.legs as { role: string; account: string; anchorAmount: number }[]) {
      if (leg.role !== "primary") continue;
      totals.set(leg.account, (totals.get(leg.account) ?? 0) + Math.abs(leg.anchorAmount));
    }
  }
  return totals;
}

const asMap = (rows: { account: string; turnover: number }[]) =>
  new Map(rows.map((r) => [r.account, r.turnover]));

describe("loadLedgerTurnover", () => {
  it("matches a full-window aggregation on a cold cache, a warm cache and a later turn", async () => {
    const memory = seed([5, 6, 7, 8, 9, 10, 11, 12]);
    const db = memory as unknown as Db;

    const cold = asMap(await loadLedgerTurnover(db, 6, 11));
    expect(cold).toEqual(direct(memory, 6, 11));
    // Completed turns are now cached; the newest turns are not.
    const cached = memory.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION).docs.map((d) => d._id);
    const liveFrom = 11 - LEDGER_TURNOVER_LIVE_TURNS + 1;
    expect(cached.sort()).toEqual([6, 7, 8, 9, 10, 11].filter((t) => t < liveFrom));

    expect(asMap(await loadLedgerTurnover(db, 6, 11))).toEqual(direct(memory, 6, 11));

    // A late write into a live turn is counted.
    memory.collection("ledgerEntries").docs.push(entry(11, 99));
    expect(asMap(await loadLedgerTurnover(db, 6, 11))).toEqual(direct(memory, 6, 11));

    // The window slides: the turn that left it is pruned from the cache.
    expect(asMap(await loadLedgerTurnover(db, 7, 12))).toEqual(direct(memory, 7, 12));
    expect(
      memory.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION).docs.some((d) => d._id === 6)
    ).toBe(false);
  });

  it("keeps speculative history read-only and scoped to one database and window", async () => {
    const memory = seed([5, 6, 7, 8]);
    const db = memory as unknown as Db;
    const history = prefetchLedgerHistory(db, 5, 8);
    expect(await history?.read).toBeDefined();
    expect(memory.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION).docs).toHaveLength(0);
    const other = seed([5, 8]);
    const elsewhere = await loadLedgerTurnoverAndCount(other as unknown as Db, 5, 8, history);
    expect(asMap(elsewhere.ledgerTurnover)).toEqual(direct(other, 5, 8));
    const later = await loadLedgerTurnoverAndCount(db, 6, 9, history);
    expect(asMap(later.ledgerTurnover)).toEqual(direct(memory, 6, 9));
  });

  it("retries a failed speculative column read inside the report", async () => {
    const memory = seed([5, 6, 7, 8]);
    const db = memory as unknown as Db;
    const cache = memory.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION);
    const cursor = cache.find();
    vi.spyOn(cursor, "toArray").mockRejectedValueOnce(new Error("interrupted"));
    vi.spyOn(cache, "find").mockReturnValueOnce(cache.find()).mockReturnValueOnce(cursor);
    const history = prefetchLedgerHistory(db, 5, 8);
    expect(await history?.read).toBeUndefined();
    const result = await loadLedgerTurnoverAndCount(db, 5, 8, history);
    expect(result.ledgerEntryCount).toBe(20);
    expect(asMap(result.ledgerTurnover)).toEqual(direct(memory, 5, 8));
  });

  it("uses the full rows if the missing turns changed during a backfill", async () => {
    const memory = seed([5, 6, 7, 8]);
    const old = createInMemoryDb();
    old.seed(LEDGER_TURNOVER_BY_TURN_COLLECTION, [{ _id: 6, entryCount: 5 }]);
    const cached = { _id: 5, accounts: [{ account: "cached", turnover: 2 }], entryCount: 9 };
    memory.seed(LEDGER_TURNOVER_BY_TURN_COLLECTION, [cached]);
    const cache = memory.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION);
    vi.spyOn(cache, "find").mockReturnValueOnce(
      old.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION).find()
    );
    const result = await loadLedgerTurnoverAndCount(memory as unknown as Db, 5, 8);
    expect(result.ledgerEntryCount).toBe(24);
    expect(asMap(result.ledgerTurnover)).toEqual(direct(memory, 6, 8).set("cached", 2));
    expect(cache.docs).toEqual([cached, expect.objectContaining({ _id: 6, entryCount: 5 })]);
  });

  it("still fills missing turns when only the optional projection fails", async () => {
    const memory = seed([5, 6, 7, 8]);
    const cache = memory.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION);
    const cursor = cache.find();
    vi.spyOn(cursor, "toArray").mockRejectedValueOnce(new Error("projection interrupted"));
    vi.spyOn(cache, "find").mockReturnValueOnce(cursor);
    const result = await loadLedgerTurnoverAndCount(memory as unknown as Db, 5, 8);
    expect(result.ledgerEntryCount).toBe(20);
    expect(asMap(result.ledgerTurnover)).toEqual(direct(memory, 5, 8));
  });

  it("counts turns with no ledger entries without re-reading them", async () => {
    const memory = seed([3, 6]);
    const db = memory as unknown as Db;
    expect(asMap(await loadLedgerTurnover(db, 2, 8))).toEqual(direct(memory, 2, 8));
    const empty = memory
      .collection(LEDGER_TURNOVER_BY_TURN_COLLECTION)
      .docs.find((d) => d._id === 4);
    expect(empty).toMatchObject({ accounts: [], entryCount: 0 });
  });

  it("keeps the window entry count exact across cache fills and late live writes", async () => {
    const memory = seed([5, 6, 7, 8, 9, 10, 11]);
    const db = memory as unknown as Db;
    const first = await loadLedgerTurnoverAndCount(db, 6, 11);
    expect(first.ledgerEntryCount).toBe(30);
    expect(asMap(first.ledgerTurnover)).toEqual(direct(memory, 6, 11));

    memory.collection("ledgerEntries").docs.push(entry(11, 99));
    const second = await loadLedgerTurnoverAndCount(db, 6, 11);
    expect(second.ledgerEntryCount).toBe(31);
    expect(asMap(second.ledgerTurnover)).toEqual(direct(memory, 6, 11));

    const next = await loadLedgerTurnoverAndCount(db, 7, 12);
    expect(next.ledgerEntryCount).toBe(26);
  });
  it("counts entries without primary legs and backfills legacy cached counts in one write", async () => {
    const memory = seed([5, 6, 7, 8]);
    const db = memory as unknown as Db;
    memory
      .collection("ledgerEntries")
      .docs.push(
        { ...entry(5, 99), legs: [] },
        { ...entry(6, 99), legs: [{ role: "counter", account: "system", anchorAmount: 25 }] }
      );
    const legacy = {
      _id: 5,
      accounts: [{ account: "cached", turnover: 20 }],
      computedAt: new Date(),
    };
    memory.seed(LEDGER_TURNOVER_BY_TURN_COLLECTION, [legacy]);
    const cache = memory.collection(LEDGER_TURNOVER_BY_TURN_COLLECTION);
    const writes = vi.spyOn(cache, "bulkWrite");
    const result = await loadLedgerTurnoverAndCount(db, 5, 8);

    expect(result.ledgerEntryCount).toBe(22);
    expect(asMap(result.ledgerTurnover)).toEqual(direct(memory, 6, 8).set("cached", 20));
    expect(writes).toHaveBeenCalledOnce();
    expect(cache.docs).toEqual([
      { ...legacy, entryCount: 6 },
      expect.objectContaining({ _id: 6, entryCount: 6 }),
    ]);
    const reads = vi.mocked(memory.collection("ledgerEntries").aggregate);
    expect(reads).toHaveBeenCalledTimes(2);
  });
});
