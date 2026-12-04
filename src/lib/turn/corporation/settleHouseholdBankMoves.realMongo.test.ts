import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { householdBankDepositMoves } from "@/lib/market/producerMarket/liveFundingRules";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { producerMoveApplier } from "./producerMoveApplier";
import { settleHouseholdBankMoves } from "./settleHouseholdBankMoves";

const lostAcknowledgement = vi.hoisted(() => ({ armed: false }));
vi.mock("@/lib/db/sessionDb", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db/sessionDb")>();
  return {
    ...original,
    withSessionDb: async (...args: Parameters<typeof original.withSessionDb>) => {
      const result = await original.withSessionDb(...args);
      if (lostAcknowledgement.armed) {
        lostAcknowledgement.armed = false;
        throw new Error("lost commit acknowledgement");
      }
      return result;
    },
  };
});
vi.mock("@/lib/db/transactionSupport", () => ({
  transactionSupportForClient: async () => true,
}));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

describe.skipIf(!REAL_MONGO_ENABLED)("household banking transactions", () => {
  let mongo: IsolatedMongod;
  let db: Db;
  beforeAll(async () => {
    mongo = await startIsolatedMongod("ahd-household-bank-", { replicaSet: "householdBank" });
    await mongo.client.db("admin").command({
      replSetInitiate: {
        _id: "householdBank",
        members: [{ _id: 0, host: new URL(mongo.uri).host }],
      },
    });
    const deadline = Date.now() + 30000;
    while (
      Date.now() < deadline &&
      !(await mongo.client.db("admin").command({ hello: 1 })).isWritablePrimary
    )
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await mongo.client.db("admin").command({ hello: 1 })).isWritablePrimary).toBe(true);
    db = mongo.db;
  }, 60000);
  beforeEach(async () => {
    lostAcknowledgement.armed = false;
    await db.dropDatabase();
    await db.collection("centralBanks").insertMany([
      { _id: "A", externalBroadMoney: 1000 },
      { _id: "B", externalBroadMoney: 1000 },
    ] as never);
    await db.collection("producerEconomyAccounts").insertMany([
      { _id: "a", cash: 100 },
      { _id: "b", cash: 100 },
    ] as never);
  });
  afterAll(async () => {
    if (mongo) await stopIsolatedMongod(mongo);
  });

  it("rolls back one bank, then resumes and replays without double payment or duplicate ledger failure", async () => {
    const planned = householdBankDepositMoves("world", 3, [
      {
        walletId: "a",
        stateId: "a",
        centralBankId: "A",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -10,
      },
      {
        walletId: "b",
        stateId: "b",
        centralBankId: "B",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -20,
      },
    ]);
    const input = {
      worldEpoch: "world",
      turn: 3,
      planned,
      opening: { a: 100, b: 100 },
      stateForWallet: (wallet: string) => wallet,
      apply: producerMoveApplier(db, 3),
    };
    let fail = true;
    const applyInTransaction: NonNullable<
      Parameters<typeof settleHouseholdBankMoves>[1]["applyInTransaction"]
    > = async (tx, moves, options) => {
      await producerMoveApplier(tx, 3)(moves, options);
      if (fail && moves[0].legs[0].filter?._id === "A") throw new Error("injected rollback");
    };
    await expect(settleHouseholdBankMoves(db, { ...input, applyInTransaction })).rejects.toThrow(
      "injected rollback"
    );
    expect(
      (await db.collection("centralBanks").findOne({ _id: "A" } as never))?.externalBroadMoney
    ).toBe(1000);
    expect(
      (await db.collection("producerEconomyAccounts").findOne({ _id: "a" } as never))?.cash
    ).toBe(100);
    fail = false;
    expect(await settleHouseholdBankMoves(db, { ...input, applyInTransaction })).toEqual({
      a: 90,
      b: 80,
    });
    expect(await settleHouseholdBankMoves(db, { ...input, applyInTransaction })).toEqual({
      a: 90,
      b: 80,
    });
    expect(await db.collection("bankMoneyMoves").countDocuments()).toBe(2);
    expect(await db.collection("ledgerEntries").countDocuments()).toBe(2);
    expect(
      (await db.collection("centralBanks").findOne({ _id: "A" } as never))?.externalBroadMoney
    ).toBe(990);
    expect(
      (await db.collection("producerEconomyAccounts").findOne({ _id: "b" } as never))?.cash
    ).toBe(120);
  });

  it("retries a real write conflict without leaking callback effects from the aborted attempt", async () => {
    const moves = householdBankDepositMoves("world", 3, [
      {
        walletId: "a",
        stateId: "a",
        centralBankId: "A",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -10,
      },
    ]);
    let attempts = 0;
    const committed = await withSessionDb(db, async (tx) => {
      attempts++;
      const applied: typeof moves = [];
      await tx.collection("centralBanks").findOne({ _id: "A" } as never);
      if (attempts === 1)
        await db
          .collection("centralBanks")
          .updateOne({ _id: "A" } as never, { $inc: { externalBroadMoney: 1 } });
      await producerMoveApplier(tx, 3)(moves, {
        tolerateRejected: true,
        onApplied: (move) => applied.push(move),
      });
      return applied;
    });
    expect(attempts).toBe(2);
    expect(committed).toHaveLength(1);
    expect(
      (await db.collection("centralBanks").findOne({ _id: "A" } as never))?.externalBroadMoney
    ).toBe(991);
    expect(await db.collection("bankMoneyMoves").countDocuments()).toBe(1);
    expect(await db.collection("ledgerEntries").countDocuments()).toBe(1);
  });

  it("does not abort replay when post-commit telemetry fails", async () => {
    const moves = householdBankDepositMoves("world", 3, [
      {
        walletId: "a",
        stateId: "a",
        centralBankId: "A",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -10,
      },
    ]);
    await withSessionDb(db, (tx) => producerMoveApplier(tx, 3)(moves));
    const failedTelemetry = new Proxy(db, {
      get(target, key) {
        if (key === "collection")
          return (name: string) => {
            if (name === "bankingTelemetry") throw new Error("telemetry unavailable");
            return target.collection(name);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    let confirmed = 0;
    await withSessionDb(failedTelemetry, (tx) =>
      producerMoveApplier(tx, 3)(moves, {
        onApplied: () => {
          confirmed++;
        },
      })
    );
    expect(confirmed).toBe(1);
    expect(
      (await db.collection("producerEconomyAccounts").findOne({ _id: "a" } as never))?.cash
    ).toBe(110);
    expect(await db.collection("ledgerEntries").countDocuments()).toBe(1);
  });

  it("replays safely after a committed batch loses its acknowledgement", async () => {
    const planned = householdBankDepositMoves("world", 3, [
      {
        walletId: "a",
        stateId: "a",
        centralBankId: "A",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -10,
      },
      {
        walletId: "b",
        stateId: "b",
        centralBankId: "B",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -20,
      },
    ]);
    const input = {
      worldEpoch: "world",
      turn: 3,
      planned,
      opening: { a: 100, b: 100 },
      stateForWallet: (id: string) => id,
      apply: producerMoveApplier(db, 3),
      applyInTransaction: (
        tx: Db,
        moves: typeof planned,
        options: { tolerateRejected: boolean; onApplied: (move: (typeof planned)[number]) => void }
      ) => producerMoveApplier(tx, 3)(moves, options),
    };
    lostAcknowledgement.armed = true;
    await expect(settleHouseholdBankMoves(db, input)).rejects.toThrow(
      "lost commit acknowledgement"
    );
    expect(await db.collection("bankMoneyMoves").countDocuments()).toBe(2);
    expect(await settleHouseholdBankMoves(db, input)).toEqual({ a: 90, b: 80 });
    expect(await db.collection("ledgerEntries").countDocuments()).toBe(2);
    expect(
      (await db.collection("centralBanks").findOne({ _id: "A" } as never))?.externalBroadMoney
    ).toBe(990);
    expect(
      (await db.collection("producerEconomyAccounts").findOne({ _id: "b" } as never))?.cash
    ).toBe(120);
  });

  it("rolls back a bank debit when its household credit cannot land", async () => {
    await db.collection("producerEconomyAccounts").deleteOne({ _id: "a" } as never);
    await db.collection("producerEconomyAccounts").insertOne({ _id: "c", cash: 100 } as never);
    const planned = householdBankDepositMoves("world", 3, [
      {
        walletId: "c",
        stateId: "c",
        centralBankId: "A",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -5,
      },
      {
        walletId: "a",
        stateId: "a",
        centralBankId: "A",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -10,
      },
      {
        walletId: "b",
        stateId: "b",
        centralBankId: "B",
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1000,
        netDepositLocal: -20,
      },
    ]);
    const input = {
      worldEpoch: "world",
      turn: 3,
      planned,
      opening: { a: 100, b: 100, c: 100 },
      stateForWallet: (id: string) => id,
      apply: producerMoveApplier(db, 3),
      applyInTransaction: (
        tx: Db,
        moves: typeof planned,
        options: { tolerateRejected: boolean; onApplied: (move: (typeof planned)[number]) => void }
      ) => producerMoveApplier(tx, 3)(moves, options),
    };
    await expect(settleHouseholdBankMoves(db, input)).rejects.toThrow("partial");
    expect(
      (await db.collection("centralBanks").findOne({ _id: "A" } as never))?.externalBroadMoney
    ).toBe(1000);
    expect(
      (await db.collection("producerEconomyAccounts").findOne({ _id: "c" } as never))?.cash
    ).toBe(100);
    expect(await db.collection("bankMoneyMoves").countDocuments()).toBe(1);
    expect(await db.collection("ledgerEntries").countDocuments()).toBe(1);
    expect(await db.collection("bankingTelemetry").countDocuments()).toBe(0);
    await db.collection("producerEconomyAccounts").insertOne({ _id: "a", cash: 100 } as never);
    expect(await settleHouseholdBankMoves(db, input)).toEqual({ a: 90, b: 80, c: 95 });
    expect(
      (await db.collection("centralBanks").findOne({ _id: "A" } as never))?.externalBroadMoney
    ).toBe(985);
    expect(
      (await db.collection("producerEconomyAccounts").findOne({ _id: "a" } as never))?.cash
    ).toBe(110);
    expect(await db.collection("ledgerEntries").countDocuments()).toBe(3);
  });
});
