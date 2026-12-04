import { expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { householdBankDepositMoves } from "@/lib/market/producerMarket/liveFundingRules";
import { producerMoveApplier } from "./fundedProducerTurn";
import {
  quoteFundedHouseholdBankMoves,
  settleHouseholdBankMoves,
} from "./settleHouseholdBankMoves";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it("settles a deposit up to the funded wallet balance after the opening quote changes", async () => {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  const cash = 352_502.0940550956;
  const pool = 13_618_437_682_021.879;
  memory.seed("centralBanks", [{ _id: "SE", externalBroadMoney: pool }]);
  memory.seed("producerEconomyAccounts", [{ _id: "household", cash }]);
  const quote = {
    walletId: "household",
    stateId: "SE_STH",
    centralBankId: "SE",
    currencyCode: "SEK",
    localPerAnchor: 10,
    centralBankCashLocal: pool,
    netDepositLocal: 370_923.53,
  };
  const closing = await settleHouseholdBankMoves(db, {
    worldEpoch: "world",
    turn: 3,
    planned: await quoteFundedHouseholdBankMoves(db, "world", 3, [quote]),
    opening: {},
    stateForWallet: () => "SE_STH",
    apply: producerMoveApplier(db, 3),
  });
  expect(closing.SE_STH).toBeCloseTo(35_250.209, 8);
  expect(memory.collection("producerEconomyAccounts").docs[0].cash).toBeCloseTo(
    cash - 352_502.09,
    8
  );
  expect(Number(memory.collection("centralBanks").docs[0].externalBroadMoney) - pool).toBeCloseTo(
    352_502.09,
    2
  );
  expect(memory.collection("bankMoneyMoves").docs).toHaveLength(1);
  expect(memory.collection("bankMoneyMoves").docs[0].status).toBe("applied");
});

it("publishes only applied transfers and preserves the original quote on replay", async () => {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  const pool = 750_000_000_000_000;
  memory.seed("centralBanks", [{ _id: "US", externalBroadMoney: pool }]);
  memory.seed("producerEconomyAccounts", [
    { _id: "funded", cash: 10_000 },
    { _id: "short", cash: 1 },
  ]);
  const quote = (walletId: string, netDepositLocal: number) => ({
    walletId,
    stateId: walletId,
    centralBankId: "US",
    currencyCode: "USD",
    localPerAnchor: 2,
    centralBankCashLocal: pool,
    netDepositLocal,
  });
  const settle = (planned: ReturnType<typeof householdBankDepositMoves>) =>
    settleHouseholdBankMoves(db, {
      worldEpoch: "world",
      turn: 3,
      planned,
      opening: { funded: 10, short: 20 },
      stateForWallet: (wallet) => wallet,
      apply: producerMoveApplier(db, 3),
    });

  const closing = await settle(
    householdBankDepositMoves("world", 3, [quote("funded", 6_437.49), quote("short", 50)])
  );
  expect(closing).toEqual({ funded: 10 + 6_437.25 / 2, short: 20 });
  expect(memory.collection("centralBanks").docs[0].externalBroadMoney).toBe(pool + 6_437.25);
  expect(memory.collection("producerEconomyAccounts").docs.map((row) => row.cash)).toEqual([
    10_000 - 6_437.25,
    1,
  ]);
  expect(await settle(householdBankDepositMoves("world", 3, [quote("funded", -20)]))).toEqual(
    closing
  );
  expect(memory.collection("centralBanks").docs[0].externalBroadMoney).toBe(pool + 6_437.25);
});

it("settles independent banks concurrently while keeping each bank's moves in order", async () => {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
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
    {
      walletId: "c",
      stateId: "c",
      centralBankId: "A",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 1000,
      netDepositLocal: -30,
    },
  ]);
  const calls: string[][] = [];
  let active = 0;
  let peak = 0;
  const closing = await settleHouseholdBankMoves(db, {
    worldEpoch: "world",
    turn: 3,
    planned,
    opening: { a: 100, b: 100, c: 100 },
    stateForWallet: (wallet) => wallet,
    apply: async (moves, options) => {
      calls.push(moves.map((move) => String(move.legs[1].filter?._id)));
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      for (const move of moves) options.onApplied(move);
      active--;
    },
  });
  expect(peak).toBe(2);
  expect(calls).toEqual([["a", "c"], ["b"]]);
  expect(closing).toEqual({ a: 90, b: 80, c: 70 });
});

it("replays concurrent bank groups without moving balances twice", async () => {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  memory.seed("centralBanks", [
    { _id: "A", externalBroadMoney: 1000 },
    { _id: "B", externalBroadMoney: 1000 },
  ]);
  memory.seed("producerEconomyAccounts", [
    { _id: "a", cash: 100 },
    { _id: "b", cash: 100 },
  ]);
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
  const settle = () =>
    settleHouseholdBankMoves(db, {
      worldEpoch: "world",
      turn: 3,
      planned,
      opening: { a: 100, b: 100 },
      stateForWallet: (wallet) => wallet,
      apply: producerMoveApplier(db, 3),
    });
  expect(await settle()).toEqual({ a: 90, b: 80 });
  expect(await settle()).toEqual({ a: 90, b: 80 });
  expect(memory.collection("centralBanks").docs.map((row) => row.externalBroadMoney)).toEqual([
    990, 980,
  ]);
  expect(memory.collection("producerEconomyAccounts").docs.map((row) => row.cash)).toEqual([
    110, 120,
  ]);
  expect(memory.collection("bankMoneyMoves").docs).toHaveLength(2);
});

it("keeps closing state key order when bank groups finish in reverse order", async () => {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  const planned = householdBankDepositMoves("world", 3, [
    {
      walletId: "a",
      stateId: "a",
      centralBankId: "A",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 1000,
      netDepositLocal: 10,
    },
    {
      walletId: "b",
      stateId: "b",
      centralBankId: "B",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 1000,
      netDepositLocal: 20,
    },
    {
      walletId: "c",
      stateId: "c",
      centralBankId: "A",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 1000,
      netDepositLocal: 30,
    },
  ]);
  for (const opening of [{}, { b: 5 }] as Record<string, number>[]) {
    const closing = await settleHouseholdBankMoves(db, {
      worldEpoch: "world",
      turn: 3,
      planned,
      opening,
      stateForWallet: (wallet) => wallet,
      apply: async (moves, options) => {
        if (moves[0].legs[0].filter?._id === "a")
          await new Promise((resolve) => setTimeout(resolve, 10));
        for (const move of moves) options.onApplied(move);
      },
    });
    expect(Object.keys(closing)).toEqual("b" in opening ? ["b", "a", "c"] : ["a", "b", "c"]);
    expect(closing).toEqual({ a: 10, b: "b" in opening ? 25 : 20, c: 30 });
  }
});
