import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { applyMoneyMove, resumeMoneyMove } from "./moneyMove";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it("reuses fresh precision reads for a batched credit cohort", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("sources", [{ _id: "source", cash: 100 }]);
  memory.seed(
    "recipients",
    Array.from({ length: 8 }, (_, i) => ({ _id: `r:${i}`, cash: 0 }))
  );
  const reads = vi.spyOn(memory.collection("recipients"), "find");
  const result = await applyMoneyMove(db, {
    key: "batch:credits",
    kind: "test",
    legs: [
      {
        kind: "debit",
        amount: 80,
        collection: "sources",
        filter: { _id: "source" },
        path: "cash",
        note: "source",
      },
      ...Array.from({ length: 8 }, (_, i) => ({
        kind: "credit" as const,
        amount: 10,
        collection: "recipients",
        filter: { _id: `r:${i}` },
        path: "cash",
        note: `recipient ${i}`,
      })),
    ],
  });
  expect(result.status).toBe("applied");
  expect(reads).toHaveBeenCalledTimes(1);
  expect(memory.collection("recipients").docs.map((row) => row.cash)).toEqual(Array(8).fill(10));
  expect(memory.collection("sources").docs[0].cash).toBe(20);
});

it("uses the preflight target and claimed journal for fresh single cash legs", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("wallets", [
    { _id: "payer", cash: 10 },
    { _id: "payee", cash: 0 },
  ]);
  const targetRead = vi.spyOn(memory.collection("wallets"), "findOne");
  const journalRead = vi.spyOn(memory.collection("bankMoneyMoves"), "findOne");
  const result = await applyMoneyMove(db, {
    key: "fresh:single",
    kind: "test",
    legs: [
      {
        kind: "debit",
        amount: 10,
        collection: "wallets",
        filter: { _id: "payer" },
        path: "cash",
        note: "payer",
      },
      {
        kind: "credit",
        amount: 10,
        collection: "wallets",
        filter: { _id: "payee" },
        path: "cash",
        note: "payee",
      },
    ],
  });
  expect(result.status).toBe("applied");
  expect(targetRead).not.toHaveBeenCalled();
  expect(
    journalRead.mock.calls.filter(
      ([, options]) =>
        options &&
        "projection" in options &&
        "genericMoneyMoveVersion" in (options.projection as object)
    )
  ).toHaveLength(0);
  expect(memory.collection("wallets").docs.map((row) => row.cash)).toEqual([0, 10]);
});

it("reads target and journal again on a resumed leg", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("wallets", [{ _id: "payee", cash: 0 }]);
  const key = "resume:fresh-reads";
  expect(
    (
      await applyMoneyMove(db, {
        key,
        kind: "test",
        legs: [
          { kind: "mint", amount: 10, note: "source" },
          {
            kind: "credit",
            amount: 10,
            collection: "wallets",
            filter: { _id: "payee" },
            path: "cash",
            note: "payee",
          },
        ],
      })
    ).status
  ).toBe("applied");
  await db
    .collection("bankMoneyMoves")
    .updateOne({ _id: key }, { $set: { status: "partial", "legs.1.applied": false } });
  const receiver = memory.collection("wallets").docs[0];
  await db.collection("wallets").updateOne(
    { _id: "payee" },
    {
      $set: {
        pendingMoneyMoveReceipt: {
          key,
          index: 1,
          generation: receiver.moneyMoveRevision,
          outcome: "applied",
        },
      },
    }
  );
  const targetRead = vi.spyOn(memory.collection("wallets"), "findOne");
  const journalRead = vi.spyOn(memory.collection("bankMoneyMoves"), "findOne");
  expect((await resumeMoneyMove(db, key)).status).toBe("applied");
  expect(targetRead).toHaveBeenCalled();
  expect(journalRead).toHaveBeenCalled();
  expect(memory.collection("wallets").docs[0].cash).toBe(10);
});

it("re-reads both witnesses after a competing generation defeats the first attempt", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("wallets", [{ _id: "payee", cash: 0 }]);
  const wallet = memory.collection("wallets");
  const write = wallet.updateOne.bind(wallet);
  let misses = 0;
  wallet.updateOne = (async (...args: Parameters<typeof write>) => {
    if (misses++ < 2)
      return { matchedCount: 0, modifiedCount: 0 } as Awaited<ReturnType<typeof write>>;
    return write(...args);
  }) as typeof wallet.updateOne;
  const targetRead = vi.spyOn(wallet, "findOne");
  const journalRead = vi.spyOn(memory.collection("bankMoneyMoves"), "findOne");
  const result = await applyMoneyMove(db, {
    key: "retry:generation",
    kind: "test",
    legs: [
      { kind: "mint", amount: 10, note: "source" },
      {
        kind: "credit",
        amount: 10,
        collection: "wallets",
        filter: { _id: "payee" },
        path: "cash",
        note: "payee",
      },
    ],
  });
  expect(result.status).toBe("applied");
  expect(targetRead).toHaveBeenCalledTimes(1);
  expect(
    journalRead.mock.calls.some(
      ([, options]) =>
        options &&
        "projection" in options &&
        "genericMoneyMoveVersion" in (options.projection as object)
    )
  ).toBe(true);
  expect(wallet.docs[0].cash).toBe(10);
});

it("starts disjoint credit collection batches together after the debit", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("payer", [{ _id: "p", cash: 40 }]);
  for (const name of ["left", "right"])
    memory.seed(name, [
      { _id: `${name}:1`, cash: 0 },
      { _id: `${name}:2`, cash: 0 },
    ]);
  const started = new Set<string>();
  let release!: () => void;
  let bothStarted!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const together = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  for (const name of ["left", "right"]) {
    const collection = memory.collection(name);
    const write = collection.bulkWrite.bind(collection);
    collection.bulkWrite = (async (...args: Parameters<typeof write>) => {
      started.add(name);
      if (started.size === 2) bothStarted();
      await gate;
      return write(...args);
    }) as typeof collection.bulkWrite;
  }
  const move = applyMoneyMove(db, {
    key: "parallel:credits",
    kind: "test",
    legs: [
      {
        kind: "debit",
        amount: 40,
        collection: "payer",
        filter: { _id: "p" },
        path: "cash",
        note: "payer",
      },
      ...["left", "right"].flatMap((collection) =>
        [1, 2].map((n) => ({
          kind: "credit" as const,
          amount: 10,
          collection,
          filter: { _id: `${collection}:${n}` },
          path: "cash",
          note: "payee",
        }))
      ),
    ],
  });
  try {
    await Promise.race([
      together,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("credit batches serialized")), 2000)
      ),
    ]);
    expect(memory.collection("payer").docs[0].cash).toBe(0);
  } finally {
    release();
  }
  expect((await move).status).toBe("applied");
  expect(started.size).toBe(2);
});

it("acknowledges corporation and economy debit cohorts in one journal write", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("corporations", [
    { _id: "c:0", cash: 20 },
    { _id: "c:1", cash: 20 },
  ]);
  memory.seed("producerEconomyAccounts", [
    { _id: "e:0", cash: 20 },
    { _id: "e:1", cash: 20 },
  ]);
  memory.seed(
    "wallets",
    Array.from({ length: 4 }, (_, i) => ({ _id: `w:${i}`, cash: 0 }))
  );
  const journalWrites = vi.spyOn(memory.collection("bankMoneyMoves"), "updateOne");
  const debits = ["corporations", "producerEconomyAccounts"].flatMap((collection, group) =>
    Array.from({ length: 2 }, (_, i) => ({
      kind: "debit" as const,
      amount: 10,
      collection,
      filter: { _id: `${group === 0 ? "c" : "e"}:${i}` },
      path: "cash",
      note: `source ${group}:${i}`,
    }))
  );
  const result = await applyMoneyMove(db, {
    key: "batch:overlap",
    kind: "test",
    record: { batchIndependentDebits: true },
    legs: [
      ...debits,
      ...Array.from({ length: 4 }, (_, i) => ({
        kind: "credit" as const,
        amount: 10,
        collection: "wallets",
        filter: { _id: `w:${i}` },
        path: "cash",
        note: `recipient ${i}`,
      })),
    ],
  });
  expect(result.status).toBe("applied");
  const debitAcknowledgements = journalWrites.mock.calls.filter(
    ([, update]) =>
      update &&
      typeof update === "object" &&
      "$set" in update &&
      Object.keys(update.$set as object).length === 4 &&
      Object.hasOwn(update.$set as object, "legs.0.applied")
  );
  expect(debitAcknowledgements).toHaveLength(1);
  const ackUpdate = debitAcknowledgements[0][1] as { $set?: Record<string, unknown> };
  expect(ackUpdate.$set).toMatchObject({
    "legs.0.applied": true,
    "legs.1.applied": true,
    "legs.2.applied": true,
    "legs.3.applied": true,
  });
  expect(memory.collection("wallets").docs.map((row) => row.cash)).toEqual(Array(4).fill(10));
});

it("keeps an insufficient cash refusal stable across resume", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("wallets", [
    { _id: "a", cash: 10 },
    { _id: "b", cash: 0 },
    { _id: "receiver", cash: 0 },
  ]);
  const result = await applyMoneyMove(db, {
    key: "partial:cash",
    kind: "test",
    legs: [
      {
        kind: "debit",
        amount: 10,
        collection: "wallets",
        filter: { _id: "a" },
        path: "cash",
        note: "a",
      },
      {
        kind: "debit",
        amount: 10,
        collection: "wallets",
        filter: { _id: "b" },
        path: "cash",
        note: "b",
      },
      {
        kind: "credit",
        amount: 20,
        collection: "wallets",
        filter: { _id: "receiver" },
        path: "cash",
        note: "receiver",
      },
    ],
  });
  expect(result.status).toBe("partial");
  expect(memory.collection("wallets").docs.find((row) => row._id === "receiver")?.cash).toBe(0);
  expect((await resumeMoneyMove(db, "partial:cash")).status).toBe("partial");
  expect(memory.collection("wallets").docs.find((row) => row._id === "receiver")?.cash).toBe(0);
  expect(memory.collection("wallets").docs.find((row) => row._id === "a")?.cash).toBe(0);
});

it("acknowledges a delivered receipt after a crash without crediting again", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("wallets", [{ _id: "receiver", cash: 0 }]);
  const key = "resume:receipt";
  expect(
    (
      await applyMoneyMove(db, {
        key,
        kind: "test",
        legs: [
          { kind: "mint", amount: 10, note: "source" },
          {
            kind: "credit",
            amount: 10,
            collection: "wallets",
            filter: { _id: "receiver" },
            path: "cash",
            note: "receiver",
          },
        ],
      })
    ).status
  ).toBe("applied");
  const receiver = memory.collection("wallets").docs[0];
  await db.collection<{ _id: string }>("bankMoneyMoves").updateOne(
    { _id: key },
    {
      $set: { status: "partial", "legs.1.applied": false },
    }
  );
  await db.collection<{ _id: string }>("wallets").updateOne(
    { _id: "receiver" },
    {
      $set: {
        pendingMoneyMoveReceipt: {
          key,
          index: 1,
          generation: receiver.moneyMoveRevision,
          outcome: "applied",
        },
      },
    }
  );
  expect((await resumeMoneyMove(db, key)).status).toBe("applied");
  expect(memory.collection("wallets").docs[0].cash).toBe(10);
  expect(memory.collection("wallets").docs[0].pendingMoneyMoveReceipt).toBeUndefined();
});
