import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { loadArrearsView } from "@/lib/corporations/queries/corporationDetail/arrears";
import { producerPayableReceiptKeys } from "./payablesRules";
import { producerCashTransition } from "./cashSettlementRules";
import { MAX_PRODUCER_TX_LEGS, trySettleProducerCashTx } from "./producerTxSettlement";

const { assertTransactionSupportAtBootMock, runRequiredTransactionMock } = vi.hoisted(() => ({
  assertTransactionSupportAtBootMock: vi.fn<() => Promise<boolean>>(),
  runRequiredTransactionMock: vi.fn(),
}));

vi.mock("@/lib/db/transactionSupport", () => ({
  assertTransactionSupportAtBoot: assertTransactionSupportAtBootMock,
}));

vi.mock("@/lib/db/runRequiredTransaction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/runRequiredTransaction")>();
  return {
    ...actual,
    runRequiredTransaction: runRequiredTransactionMock,
  };
});

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn(), getMongoClient: vi.fn() }));

const corpA = new ObjectId("aaaaaaaaaaaaaaaaaaaaaaaa");
const corpB = new ObjectId("bbbbbbbbbbbbbbbbbbbbbbbb");
const ownerId = new ObjectId("cccccccccccccccccccccccc");

function makeDbWithTx() {
  const memory = createInMemoryDb();
  const fakeSession = { id: "tx-session" } as unknown as ClientSession;
  const fakeClient = { fake: true };
  const recordedOps: Array<{
    collection: string;
    method: string;
    hasSession: boolean;
    args: unknown[];
  }> = [];

  const snapshotDb = () =>
    new Map(
      ["corporations", "producerEconomyAccounts", "ledgerEntries", "bankMoneyMoves"].map((name) => [
        name,
        structuredClone(memory.collection(name).docs),
      ])
    );

  const restoreDb = (snap: Map<string, Document[]>) => {
    for (const [name, docs] of snap) {
      const col = memory.collection(name);
      col.docs.splice(0, col.docs.length, ...docs);
    }
  };

  runRequiredTransactionMock.mockImplementation(
    async (body: (session: ClientSession) => Promise<unknown>) => {
      const snap = snapshotDb();
      try {
        return await body(fakeSession);
      } catch (error) {
        restoreDb(snap);
        throw error;
      }
    }
  );

  const baseDb = memory as unknown as Db;
  const db = new Proxy(baseDb, {
    get(target, prop) {
      if (prop === "client") return fakeClient;
      if (prop !== "collection") {
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (name: string) => {
        const col = target.collection(name);
        return new Proxy(col, {
          get(c, method) {
            const value = Reflect.get(c, method);
            if (typeof value !== "function") return value;
            if (method === "findOne" || method === "insertOne" || method === "bulkWrite") {
              return (...args: unknown[]) => {
                const optIdx =
                  method === "findOne" || method === "insertOne" || method === "bulkWrite" ? 1 : -1;
                const opts = (args[optIdx] as { session?: ClientSession } | undefined) ?? {};
                recordedOps.push({
                  collection: name,
                  method: String(method),
                  hasSession: opts.session === fakeSession,
                  args,
                });
                return value.apply(c, args);
              };
            }
            return value.bind(c);
          },
        });
      };
    },
  });

  return { memory, db, recordedOps };
}

function makeProducerTransition(overrides?: { corpACash?: number; corpBCash?: number }) {
  const payableKeys = producerPayableReceiptKeys(corpA.toHexString());
  const base = producerCashTransition({
    worldEpoch: "epoch1",
    turn: 5,
    receiptDigest: "d".repeat(64),
    opening: [
      { id: "corpA", cash: 500 },
      { id: "corpB", cash: 100 },
      { id: "hh", cash: 0 },
    ],
    closing: [
      { id: "corpA", cash: 350 },
      { id: "corpB", cash: 200 },
      { id: "hh", cash: 50 },
    ],
    bindings: [
      {
        kind: "corporation",
        accountId: "corpA",
        corporationId: corpA.toHexString(),
        currency: "USD",
        localPerAnchor: 2,
        openingCashLocal: overrides?.corpACash ?? 1000,
      },
      {
        kind: "corporation",
        accountId: "corpB",
        corporationId: corpB.toHexString(),
        currency: "USD",
        localPerAnchor: 2,
        openingCashLocal: overrides?.corpBCash ?? 200,
      },
      {
        kind: "economyAccount",
        accountId: "hh",
        economyAccountId: "hh:epoch1",
        currency: "USD",
        localPerAnchor: 2,
        openingCashLocal: 0,
      },
    ],
  });
  const ledgerId = new ObjectId("111111111111111111111111");
  const transition: BankingTransition = {
    ...base,
    event: {
      ...base.event,
      meta: {
        ...base.event.meta,
        [payableKeys.amount]: 42,
        [payableKeys.currency]: "USD",
      },
    },
    projections: [
      {
        collection: "ledgerEntries",
        note: "Complete producer cash witness",
        insert: {
          _id: ledgerId,
          turn: 5,
          createdAt: new Date("2027-01-01T00:00:00.000Z"),
          txType: "producer_market_settlement",
          legs: [],
          balanced: true,
          emitSite: "producerMarket/settlement",
        },
      },
    ],
  };
  return { transition, ledgerId };
}

function seedWorld(memory: ReturnType<typeof createInMemoryDb>, corpACash = 1000) {
  memory.seed("corporations", [
    {
      _id: corpA,
      liquidCapital: corpACash,
      liquidCurrencyCode: "USD",
      producerPayables: { worldEpoch: "epoch1", turn: 4, claims: [] },
      userId: ownerId,
    },
    {
      _id: corpB,
      liquidCapital: 200,
      liquidCurrencyCode: "USD",
      producerPayables: { worldEpoch: "epoch1", turn: 4, claims: [] },
      userId: ownerId,
    },
  ]);
  memory.seed("producerEconomyAccounts", [
    { _id: "hh:epoch1", worldEpoch: "epoch1", currency: "USD", cash: 0 },
  ]);
}

describe("producerTxSettlement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertTransactionSupportAtBootMock.mockResolvedValue(true);
  });

  it("commits debits, credits, ledger and applied journal in one transaction without legacy metadata", async () => {
    const { memory, db, recordedOps } = makeDbWithTx();
    seedWorld(memory);
    const { transition, ledgerId } = makeProducerTransition();

    const outcome = await trySettleProducerCashTx(db, transition);
    expect(outcome).toEqual({ kind: "applied", key: transition.key });
    expect(runRequiredTransactionMock).toHaveBeenCalledTimes(1);
    expect(recordedOps.length).toBeGreaterThan(0);
    expect(recordedOps.every((op) => op.hasSession)).toBe(true);

    const corpADoc = memory
      .collection("corporations")
      .docs.find((d) => String(d._id) === String(corpA))!;
    const corpBDoc = memory
      .collection("corporations")
      .docs.find((d) => String(d._id) === String(corpB))!;
    const hhDoc = memory.collection("producerEconomyAccounts").docs[0]!;
    expect(corpADoc.liquidCapital).toBe(700);
    expect(corpBDoc.liquidCapital).toBe(400);
    expect(hhDoc.cash).toBe(100);

    for (const doc of [corpADoc, corpBDoc, hhDoc]) {
      expect(doc).not.toHaveProperty("pendingMoneyMoveReceipt");
      expect(doc).not.toHaveProperty("settledKeys");
      expect(doc).not.toHaveProperty("moneyMoveRevision");
    }

    const ledgerDocs = memory.collection("ledgerEntries").docs;
    expect(ledgerDocs).toHaveLength(1);
    expect(String(ledgerDocs[0]._id)).toBe(String(ledgerId));

    const journalDocs = memory.collection("bankMoneyMoves").docs;
    expect(journalDocs).toHaveLength(1);
    expect(journalDocs[0]).toMatchObject({
      _id: transition.key,
      kind: "producer-economy",
      transitionKind: "producer-economy",
      turn: 5,
      currency: "ANCHOR",
      status: "applied",
      txSettled: true,
      legCount: 3,
      debitCount: 1,
      creditCount: 2,
      legs: [],
      projections: [],
    });

    const arrears = await loadArrearsView({
      db: memory as unknown as Db,
      corporation: corpADoc as unknown as Parameters<typeof loadArrearsView>[0]["corporation"],
      viewerUserId: ownerId.toHexString(),
      turn: 5,
      rates: new Map([["USD", 2]]),
    });
    expect(arrears?.paidLastTurn).toBe(42);
  });

  it("replays an already-applied receipt without touching balances or writing again", async () => {
    const { memory, db } = makeDbWithTx();
    seedWorld(memory);
    const { transition } = makeProducerTransition();

    expect(await trySettleProducerCashTx(db, transition)).toEqual({
      kind: "applied",
      key: transition.key,
    });
    expect(await trySettleProducerCashTx(db, transition)).toEqual({
      kind: "replayed",
      key: transition.key,
    });
    expect(await trySettleProducerCashTx(db, transition, { checkExistingFirst: true })).toEqual({
      kind: "replayed",
      key: transition.key,
    });

    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(700);
    expect(memory.collection("corporations").docs[1].liquidCapital).toBe(400);
    expect(memory.collection("producerEconomyAccounts").docs[0].cash).toBe(100);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
  });

  it("rolls back all writes when any debit guard misses", async () => {
    const { memory, db } = makeDbWithTx();
    // Corp A cash moved below the 300 debit between opening read and TX.
    seedWorld(memory, 100);
    const { transition } = makeProducerTransition({ corpACash: 1000 });

    const outcome = await trySettleProducerCashTx(db, transition);
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") {
      expect(outcome.error).toContain("aborted");
      expect(outcome.error).toContain("corporations");
    }

    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(100);
    expect(memory.collection("corporations").docs[1].liquidCapital).toBe(200);
    expect(memory.collection("producerEconomyAccounts").docs[0].cash).toBe(0);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(0);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
  });

  it("falls back to moneyMove when a partial legacy journal record exists", async () => {
    const { memory, db } = makeDbWithTx();
    seedWorld(memory);
    const { transition } = makeProducerTransition();
    memory.seed("bankMoneyMoves", [
      { _id: transition.key, kind: "producer-economy", status: "partial", legs: [] },
    ]);

    expect(await trySettleProducerCashTx(db, transition)).toEqual({ kind: "fallback" });
    expect(await trySettleProducerCashTx(db, transition, { checkExistingFirst: true })).toEqual({
      kind: "fallback",
    });
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(0);
  });

  it("falls back on standalone, clientless, oversized, or non-producer transitions", async () => {
    const { memory, db } = makeDbWithTx();
    seedWorld(memory);
    const { transition } = makeProducerTransition();

    expect(await trySettleProducerCashTx(memory as unknown as Db, transition)).toEqual({
      kind: "fallback",
    });

    assertTransactionSupportAtBootMock.mockResolvedValueOnce(false);
    expect(await trySettleProducerCashTx(db, transition)).toEqual({ kind: "fallback" });

    expect(await trySettleProducerCashTx(db, { ...transition, kind: "other-kind" })).toEqual({
      kind: "fallback",
    });

    const manyLegs = Array.from({ length: MAX_PRODUCER_TX_LEGS + 1 }, () => transition.legs[0]);
    expect(await trySettleProducerCashTx(db, { ...transition, legs: manyLegs })).toEqual({
      kind: "fallback",
    });

    expect(
      await trySettleProducerCashTx(db, {
        ...transition,
        projections: [
          {
            collection: "corporations",
            filter: { _id: corpA },
            update: { $set: { name: "x" } },
            note: "update projection",
          },
        ],
      })
    ).toEqual({ kind: "fallback" });

    expect(runRequiredTransactionMock).not.toHaveBeenCalled();
  });

  it("rejects an unbalanced transition before entering a transaction", async () => {
    const { memory, db } = makeDbWithTx();
    seedWorld(memory);
    const { transition } = makeProducerTransition();
    const broken: BankingTransition = {
      ...transition,
      legs: transition.legs.slice(0, 1),
    };

    const outcome = await trySettleProducerCashTx(db, broken);
    expect(outcome.kind).toBe("rejected");
    expect(runRequiredTransactionMock).not.toHaveBeenCalled();
  });

  it("returns the committed result if session cleanup fails after commit", async () => {
    const { RequiredTransactionCleanupError } = await import("@/lib/db/runRequiredTransaction");
    const { memory, db } = makeDbWithTx();
    seedWorld(memory);
    const { transition } = makeProducerTransition();
    runRequiredTransactionMock.mockRejectedValueOnce(
      new RequiredTransactionCleanupError(
        { kind: "applied", key: transition.key },
        new Error("endSession failed")
      )
    );

    expect(await trySettleProducerCashTx(db, transition)).toEqual({
      kind: "applied",
      key: transition.key,
    });
  });

  it("checks producer economy account exact opening cash guard", async () => {
    const { memory, db } = makeDbWithTx();
    seedWorld(memory);
    memory.collection("producerEconomyAccounts").docs[0].cash = 5;
    const { transition } = makeProducerTransition();

    const outcome = await trySettleProducerCashTx(db, transition);
    expect(outcome.kind).toBe("rejected");
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
    expect(memory.collection("corporations").docs[1].liquidCapital).toBe(200);
    expect(memory.collection("producerEconomyAccounts").docs[0].cash).toBe(5);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(0);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
  });

  it("freezes the receipt timestamp across a transient transaction retry", async () => {
    const { memory, db } = makeDbWithTx();
    seedWorld(memory);
    const { transition } = makeProducerTransition();
    let seenFirst: Date | undefined;

    runRequiredTransactionMock.mockImplementationOnce(
      async (body: (session: ClientSession) => Promise<unknown>) => {
        const fakeSession = { id: "tx-session" } as unknown as ClientSession;
        const snap = memory.collection("corporations").docs.map((d) => ({ ...d }));
        const snapAcct = memory.collection("producerEconomyAccounts").docs.map((d) => ({ ...d }));
        await body(fakeSession);
        seenFirst = memory.collection("bankMoneyMoves").docs[0].createdAt as Date;
        // Simulate driver abort + retry with fresh snapshot 1s later.
        memory.collection("corporations").docs.splice(0, snap.length, ...snap);
        memory.collection("producerEconomyAccounts").docs.splice(0, snapAcct.length, ...snapAcct);
        memory.collection("ledgerEntries").docs.length = 0;
        memory.collection("bankMoneyMoves").docs.length = 0;
        return body(fakeSession);
      }
    );

    const outcome = await trySettleProducerCashTx(db, transition);
    const seenSecond = memory.collection("bankMoneyMoves").docs[0].createdAt as Date;
    expect(outcome).toEqual({ kind: "applied", key: transition.key });
    expect(seenFirst).toBeInstanceOf(Date);
    expect(seenSecond?.getTime()).toBe(seenFirst?.getTime());
  });

  it("settles two legs targeting the same corporation (liquidCapital + operatingReserveBalance)", async () => {
    const { memory, db } = makeDbWithTx();
    seedWorld(memory, 100);
    memory.collection("corporations").docs[0].operatingReserveBalance = 500;
    const base = producerCashTransition({
      worldEpoch: "epoch1",
      turn: 6,
      receiptDigest: "e".repeat(64),
      opening: [
        { id: "corpA", cash: 50 },
        { id: "corpA:reserve", cash: 250 },
        { id: "hh", cash: 0 },
      ],
      closing: [
        { id: "corpA", cash: 0 },
        { id: "corpA:reserve", cash: 200 },
        { id: "hh", cash: 100 },
      ],
      bindings: [
        {
          kind: "corporation",
          accountId: "corpA",
          corporationId: corpA.toHexString(),
          currency: "USD",
          localPerAnchor: 2,
          openingCashLocal: 100,
        },
        {
          kind: "operatingReserve",
          accountId: "corpA:reserve",
          corporationId: corpA.toHexString(),
          currency: "USD",
          localPerAnchor: 2,
          openingCashLocal: 500,
        },
        {
          kind: "economyAccount",
          accountId: "hh",
          economyAccountId: "hh:epoch1",
          currency: "USD",
          localPerAnchor: 2,
          openingCashLocal: 0,
        },
      ],
    });
    const outcome = await trySettleProducerCashTx(db, base);
    expect(outcome).toEqual({ kind: "applied", key: base.key });
    const corpADoc = memory.collection("corporations").docs[0];
    expect(corpADoc.liquidCapital).toBe(0);
    expect(corpADoc.operatingReserveBalance).toBe(400);
    expect(memory.collection("producerEconomyAccounts").docs[0].cash).toBe(200);
  });
});
