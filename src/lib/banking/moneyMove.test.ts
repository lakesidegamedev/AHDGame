import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { applyMoneyMove, resumeMoneyMove } from "./moneyMove";
import { withSettlementReadSnapshot } from "./settlementReadSnapshot";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it("overlaps receipt release with a distinct second target and skips journal rereads", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("sources", [
    { _id: "payer", cash: 30, moneyMoveRevision: 4, settledKeys: ["earlier"] },
  ]);
  memory.seed("wallets", [{ _id: "payee", cash: 0 }]);
  const payer = memory.collection("sources");
  const payee = memory.collection("wallets");
  const journal = memory.collection("bankMoneyMoves");
  const reads = [payer, payee, journal].map((collection) => vi.spyOn(collection, "findOne"));
  const writes = vi.spyOn(journal, "updateOne");
  const precisionRead = vi.spyOn(payer, "find");
  let allowRelease!: () => void;
  let deliveryStarted!: () => void;
  const release = new Promise<void>((resolve) => {
    allowRelease = resolve;
  });
  const delivery = new Promise<void>((resolve) => {
    deliveryStarted = resolve;
  });
  const updatePayer = payer.updateOne.bind(payer);
  const updatePayee = payee.updateOne.bind(payee);
  vi.spyOn(payer, "updateOne").mockImplementation(async (filter, update, options) => {
    if (
      !Array.isArray(update) &&
      (update.$unset as Record<string, unknown> | undefined)?.pendingMoneyMoveReceipt === ""
    )
      await release;
    return updatePayer(filter, update, options);
  });
  vi.spyOn(payee, "updateOne").mockImplementation(async (filter, update, options) => {
    deliveryStarted();
    return updatePayee(filter, update, options);
  });

  const moved = withSettlementReadSnapshot(() =>
    applyMoneyMove(db, {
      key: "two-legs",
      kind: "test",
      record: { projections: [{ applied: false }] },
      legs: [
        {
          kind: "debit",
          amount: 10,
          collection: "sources",
          filter: { _id: "payer" },
          path: "cash",
          note: "debit",
        },
        {
          kind: "credit",
          amount: 10,
          collection: "wallets",
          filter: { _id: "payee" },
          path: "cash",
          note: "credit",
        },
      ],
    })
  );
  await Promise.race([delivery, moved]);
  try {
    expect(payer.docs[0].pendingMoneyMoveReceipt).toBeDefined();
    expect(writes).toHaveBeenCalledTimes(1);
  } finally {
    allowRelease();
  }
  expect(await moved).toMatchObject({ status: "applied", applied: [0, 1] });
  for (const read of reads) expect(read).not.toHaveBeenCalled();
  expect(precisionRead).toHaveBeenCalledWith(
    { _id: { $in: ["payer"] } },
    {
      projection: {
        _id: 1,
        cash: 1,
        moneyMoveRevision: 1,
        pendingMoneyMoveReceipt: 1,
        settledKeys: 1,
      },
    }
  );
  expect(writes).toHaveBeenCalledTimes(2);
  expect(payer.docs[0]).toMatchObject({
    cash: 20,
    moneyMoveRevision: 5,
    settledKeys: ["earlier", "two-legs#leg0"],
  });
  expect(payee.docs[0]).toMatchObject({
    cash: 10,
    moneyMoveRevision: 1,
    settledKeys: ["two-legs#leg1"],
  });
  expect(payer.docs[0].pendingMoneyMoveReceipt).toBeUndefined();
  expect(payee.docs[0].pendingMoneyMoveReceipt).toBeUndefined();
  expect(journal.docs[0]).toMatchObject({
    status: "partial",
    completedAt: expect.any(Date),
    ackRevision: 3,
    legs: [{ applied: true }, { applied: true }],
  });
});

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
