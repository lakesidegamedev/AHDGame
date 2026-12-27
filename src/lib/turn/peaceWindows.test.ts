vi.mock("@/lib/turn/withTurnValueSettlement", () => ({
  withTurnValueSettlement: vi.fn(
    async (db: unknown, _phase: string, _turn: number, work: (db: unknown) => unknown) => work(db)
  ),
}));
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Db } from "mongodb";

const { resolveConflict } = vi.hoisted(() => ({
  resolveConflict: vi.fn(async (..._a: unknown[]) => {}),
}));
vi.mock("@/lib/military/resolveConflict", () => ({ resolveConflict }));

import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { resolvePeaceWindows } from "./peaceWindows";

function mockDb(opts: { lapsed?: Array<Record<string, unknown>>; claimModified?: number }) {
  const updates: Array<{ filter: unknown; update: unknown }> = [];
  const db = {
    collection: (name: string) => ({
      findOne: async () => (name === "conflicts" ? (opts.lapsed?.[0] ?? null) : null),
      find: () => ({ toArray: async () => opts.lapsed ?? [] }),
      updateOne: async (filter: unknown, update: unknown) => {
        updates.push({ filter, update });
        return { modifiedCount: opts.claimModified ?? 1 };
      },
      bulkWrite: async (ops: { updateOne: { filter: unknown; update: unknown } }[]) => {
        updates.push(...ops.map((op) => op.updateOne));
        return { modifiedCount: opts.claimModified ?? ops.length };
      },
    }),
  } as unknown as Db;
  return { db, updates };
}

const lapsedWar = {
  _id: "w1",
  termsWindow: { victor: "B", imposer: "UK", target: "TR", closesTurn: 100 },
};

beforeEach(() => vi.clearAllMocks());

describe("resolvePeaceWindows", () => {
  it("white-peaces a lapsed window for the side that won the ground", async () => {
    const { db } = mockDb({ lapsed: [lapsedWar] });
    expect(await resolvePeaceWindows(db, 100)).toEqual({ resolved: 1 });
    expect(resolveConflict).toHaveBeenCalledWith(expect.anything(), lapsedWar, "B", 100, {
      endingType: "expiry",
    });
  });

  it("scopes expiry writes to pending conflicts", async () => {
    // The find and the writes are not atomic, and this project has had overlapping
    // turn runs from a rolling deploy.
    const { db, updates } = mockDb({ lapsed: [lapsedWar] });
    await resolvePeaceWindows(db, 100);
    expect(updates[0]!.filter).toMatchObject({ _id: "w1", status: "terms_pending" });
  });

  it("stamps the settlement as a white peace, so the war reaches the news wire", async () => {
    // The war did end in a settlement; it simply took nothing. Leaving it absent
    // would hide it from the wire, which only reports conflicts carrying one.
    const { db, updates } = mockDb({ lapsed: [lapsedWar] });
    await resolvePeaceWindows(db, 100);
    const stamp = updates.find(
      (u) => (u.update as { $set?: { settlement?: unknown } }).$set?.settlement
    );
    expect(stamp).toBeTruthy();
    const settlement = (stamp!.update as { $set: { settlement: Record<string, unknown> } }).$set
      .settlement;
    expect(settlement).toMatchObject({ path: "dictated", imposedBy: "UK", target: "TR" });
    expect(settlement.term).toMatchObject({ kind: "indemnity", amount: 0 });
  });

  it("skips a window with no victor rather than picking one", async () => {
    const { db } = mockDb({
      lapsed: [{ _id: "w2", termsWindow: { imposer: "UK", target: "TR", closesTurn: 100 } }],
    });
    expect(await resolvePeaceWindows(db, 100)).toEqual({ resolved: 0 });
    expect(resolveConflict).not.toHaveBeenCalled();
  });

  it("resolves nothing when no window has lapsed", async () => {
    const { db } = mockDb({ lapsed: [] });
    expect(await resolvePeaceWindows(db, 100)).toEqual({ resolved: 0 });
    expect(withTurnValueSettlement).not.toHaveBeenCalled();
  });
});
