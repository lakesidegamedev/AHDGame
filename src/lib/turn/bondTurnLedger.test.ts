import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  BOND_HISTORY_INTEREST_INDEX_KEY,
  loadPriorBondInterest,
  snapshotBondHistory,
} from "./bondTurnLedger";

const byId = (rows: Array<{ _id: ObjectId; maxInterest: number }>) =>
  Object.fromEntries(rows.map((row) => [row._id.toHexString(), row.maxInterest]));

function historyWorld() {
  const memory = createInMemoryDb();
  const ids = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()];
  // Out of order on purpose, with a dip (an older heal) and a bond with no history.
  memory.seed("bondHistory", [
    { bondId: ids[0], turn: 3, totalInterestPaid: 30.25 },
    { bondId: ids[1], turn: 1, totalInterestPaid: 5 },
    { bondId: ids[0], turn: 1, totalInterestPaid: 10.5 },
    { bondId: ids[0], turn: 4, totalInterestPaid: 29 },
    { bondId: ids[1], turn: 2, totalInterestPaid: 12.75 },
    { bondId: ids[2], turn: 9, totalInterestPaid: 0 },
    { bondId: new ObjectId(), turn: 9, totalInterestPaid: 1e9 },
  ]);
  return { memory, ids };
}

describe("loadPriorBondInterest", () => {
  it("returns the same per-bond maximum as the $max pipeline it replaces", async () => {
    const { memory, ids } = historyWorld();
    const db = memory as unknown as Db;
    const legacy = await db
      .collection("bondHistory")
      .aggregate<{ _id: ObjectId; maxInterest: number }>([
        { $match: { bondId: { $in: ids } } },
        { $group: { _id: "$bondId", maxInterest: { $max: "$totalInterestPaid" } } },
      ])
      .toArray();

    const rows = await loadPriorBondInterest(db, ids);

    expect(byId(rows)).toEqual(byId(legacy));
    expect(byId(rows)).toEqual({
      [ids[0]!.toHexString()]: 30.25,
      [ids[1]!.toHexString()]: 12.75,
      [ids[2]!.toHexString()]: 0,
    });
  });

  it("asks for the per-bond maximum through the index, sorted on its key", async () => {
    const { memory, ids } = historyWorld();
    const col = memory.collection("bondHistory");
    const aggregate = vi.spyOn(col, "aggregate");

    await loadPriorBondInterest(memory as unknown as Db, ids);

    expect(aggregate).toHaveBeenCalledTimes(1);
    const [pipeline, options] = aggregate.mock.calls[0] as unknown as [
      Array<Record<string, unknown>>,
      { hint?: unknown },
    ];
    expect(pipeline[1]).toEqual({ $sort: BOND_HISTORY_INTEREST_INDEX_KEY });
    expect(options.hint).toEqual(BOND_HISTORY_INTEREST_INDEX_KEY);
  });

  it("reads the prior cadence snapshot without aggregating history", async () => {
    const memory = createInMemoryDb();
    const id = new ObjectId();
    memory.seed("bondHistory", [
      {
        _id: `bond-history:${id}:4`,
        bondId: id,
        turn: 4,
        interestPaidSource: "settlement",
        totalInterestPaid: 12.5,
      },
    ]);
    const aggregate = vi.spyOn(memory.collection("bondHistory"), "aggregate");

    const rows = await loadPriorBondInterest(memory as unknown as Db, [id], 8, true, 4);

    expect(byId(rows)).toEqual({ [id.toHexString()]: 12.5 });
    expect(aggregate).not.toHaveBeenCalled();
  });

  it("falls back to the $max pipeline when the index is not installed yet", async () => {
    const { memory, ids } = historyWorld();
    const col = memory.collection("bondHistory");
    const real = col.aggregate.bind(col);
    const aggregate = vi.spyOn(col, "aggregate").mockImplementationOnce(
      () =>
        ({
          toArray: async () => {
            throw Object.assign(
              new Error("hint provided does not correspond to an existing index"),
              {
                codeName: "BadValue",
                code: 2,
              }
            );
          },
        }) as never
    );
    aggregate.mockImplementation((pipeline) => real(pipeline));

    const rows = await loadPriorBondInterest(memory as unknown as Db, ids);

    expect(aggregate).toHaveBeenCalledTimes(2);
    expect((aggregate.mock.calls[1]![0] as unknown[])[1]).toEqual({
      $group: { _id: "$bondId", maxInterest: { $max: "$totalInterestPaid" } },
    });
    expect(byId(rows)[ids[0]!.toHexString()]).toBe(30.25);
  });

  it("does not hide other failures behind the fallback", async () => {
    const { memory, ids } = historyWorld();
    const col = memory.collection("bondHistory");
    vi.spyOn(col, "aggregate").mockImplementation(
      () =>
        ({
          toArray: async () => {
            throw Object.assign(new Error("socket closed"), { codeName: "HostUnreachable" });
          },
        }) as never
    );

    await expect(loadPriorBondInterest(memory as unknown as Db, ids)).rejects.toThrow(
      "socket closed"
    );
  });
});

describe("snapshotBondHistory", () => {
  it("writes every live bond snapshot with a stable id", async () => {
    const memory = createInMemoryDb();
    const bond = {
      _id: new ObjectId(),
      couponRate: 0.05,
      holders: [{ units: 10 }],
      currencyCode: "USD",
      countryId: "US",
      matured: false,
      marketPrice: 98.5,
    } as unknown as Bond;
    memory.seed("bonds", [{ _id: bond._id, matured: false, marketPrice: bond.marketPrice }]);
    const insertMany = vi.spyOn(memory.collection("bondHistory"), "insertMany");
    const bondRead = vi.spyOn(memory.collection("bonds"), "find");

    const written = await snapshotBondHistory({
      db: memory as unknown as Db,
      activeBonds: [bond],
      priceByBondId: new Map([[bond._id.toString(), 1.03]]),
      fxByCurrency: new Map([["USD", 1]]),
      turn: 7,
      now: new Date(),
    });

    expect(written).toBe(1);
    expect(bondRead).not.toHaveBeenCalled();
    expect(insertMany).toHaveBeenCalledTimes(1);
    expect(memory.collection("bondHistory").docs[0].marketPrice).toBe(1.03);
    expect(insertMany.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ _id: `bond-history:${bond._id}:7` }),
    ]);
  });
});

it("skips history scans for bonds issued after the prior cadence snapshot", async () => {
  const memory = createInMemoryDb();
  const id = new ObjectId();
  const aggregate = vi.spyOn(memory.collection("bondHistory"), "aggregate");
  await snapshotBondHistory({
    db: memory as unknown as Db,
    activeBonds: [{ _id: id, marketPrice: 1, issuedAtTurn: 6 } as Bond],
    fxByCurrency: new Map(),
    turn: 8,
    cadence: 4,
    now: new Date(),
    paidInterestAnchorByBond: new Map([[String(id), 25]]),
  });
  expect(aggregate).not.toHaveBeenCalled();
  expect(memory.collection("bondHistory").docs[0].totalInterestPaid).toBe(25);
});

it("does not compound the same turn or manufacture interest without a paid claim", async () => {
  const memory = createInMemoryDb(),
    id = new ObjectId();
  memory.seed("bonds", [{ _id: id, matured: false, marketPrice: 1 }]);
  memory.seed("bondHistory", [
    { bondId: id, turn: 6, totalInterestPaid: 100, interestPaidSource: "settlement" },
  ]);
  const args = {
    db: memory as unknown as Db,
    activeBonds: [{ _id: id, marketPrice: 1, issuedAtTurn: 6 } as Bond],
    fxByCurrency: new Map(),
    turn: 7,
    now: new Date(),
    paidInterestAnchorByBond: new Map([[String(id), 25]]),
  };
  await snapshotBondHistory(args);
  await snapshotBondHistory(args);
  expect(
    await (memory as unknown as Db)
      .collection("bondHistory")
      .find({ bondId: id, turn: 7 })
      .toArray()
  ).toEqual([expect.objectContaining({ totalInterestPaid: 125 })]);
  await snapshotBondHistory({ ...args, turn: 8, paidInterestAnchorByBond: new Map() });
  expect(
    (await (memory as unknown as Db).collection("bondHistory").findOne({ bondId: id, turn: 8 }))
      ?.totalInterestPaid
  ).toBe(125);
});

it("excludes unverified historical contractual estimates from recorded payments", async () => {
  const memory = createInMemoryDb(),
    id = new ObjectId();
  memory.seed("bonds", [{ _id: id, matured: false, marketPrice: 1 }]);
  memory.seed("bondHistory", [{ bondId: id, turn: 6, totalInterestPaid: 999999 }]);
  await snapshotBondHistory({
    db: memory as unknown as Db,
    activeBonds: [{ _id: id, marketPrice: 1, issuedAtTurn: 6 } as Bond],
    fxByCurrency: new Map(),
    turn: 7,
    now: new Date(),
    paidInterestAnchorByBond: new Map([[String(id), 25]]),
  });
  expect(
    (await (memory as unknown as Db).collection("bondHistory").findOne({ bondId: id, turn: 7 }))
      ?.totalInterestPaid
  ).toBe(25);
});
