import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { householdBankDepositMoves } from "@/lib/market/producerMarket/liveFundingRules";
import { producerMoveApplier } from "./producerMoveApplier";
import { settleHouseholdBankMoves } from "./settleHouseholdBankMoves";

vi.mock("@/lib/db/transactionSupport", () => ({
  assertTransactionSupportAtBoot: vi.fn(async () => true),
}));

it("settles a country's deposits as one replayable batch", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("centralBanks", [{ _id: "US", externalBroadMoney: 100 }]);
  memory.seed("producerEconomyAccounts", [
    { _id: "wallet-a", cash: 20 },
    { _id: "wallet-b", cash: 30 },
  ]);
  const planned = householdBankDepositMoves("world", 3, [
    {
      walletId: "wallet-a",
      stateId: "A",
      centralBankId: "US",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 100,
      netDepositLocal: 10,
    },
    {
      walletId: "wallet-b",
      stateId: "B",
      centralBankId: "US",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 100,
      netDepositLocal: 15,
    },
  ]);
  const settle = () =>
    settleHouseholdBankMoves(db, {
      worldEpoch: "world",
      turn: 3,
      planned,
      opening: {},
      stateForWallet: (wallet) => (wallet === "wallet-a" ? "A" : "B"),
      apply: producerMoveApplier(db, 3),
    });
  expect(await settle()).toEqual({ A: 10, B: 15 });
  expect(await settle()).toEqual({ A: 10, B: 15 });
  expect(memory.collection("centralBanks").docs[0].externalBroadMoney).toBe(125);
  expect(memory.collection("producerEconomyAccounts").docs.map((row) => row.cash)).toEqual([
    10, 15,
  ]);
  expect(memory.collection("bankMoneyMoves").docs).toHaveLength(1);
});

it("bisects a refused country batch and applies the funded state", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("centralBanks", [{ _id: "US", externalBroadMoney: 100 }]);
  memory.seed("producerEconomyAccounts", [
    { _id: "wallet-a", cash: 20 },
    { _id: "wallet-b", cash: 1 },
  ]);
  const planned = householdBankDepositMoves("world", 3, [
    {
      walletId: "wallet-a",
      stateId: "A",
      centralBankId: "US",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 100,
      netDepositLocal: 10,
    },
    {
      walletId: "wallet-b",
      stateId: "B",
      centralBankId: "US",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 100,
      netDepositLocal: 10,
    },
  ]);
  const closing = await settleHouseholdBankMoves(db, {
    worldEpoch: "world",
    turn: 3,
    planned,
    opening: {},
    stateForWallet: (wallet) => (wallet === "wallet-a" ? "A" : "B"),
    apply: producerMoveApplier(db, 3),
  });
  expect(closing).toEqual({ A: 10 });
  expect(memory.collection("centralBanks").docs[0].externalBroadMoney).toBe(110);
  expect(memory.collection("producerEconomyAccounts").docs.map((row) => row.cash)).toEqual([10, 1]);
});

it("coalesces a country's withdrawals into one guarded bank debit", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("centralBanks", [{ _id: "US", externalBroadMoney: 30 }]);
  memory.seed("producerEconomyAccounts", [
    { _id: "wallet-a", cash: 0 },
    { _id: "wallet-b", cash: 0 },
  ]);
  const planned = householdBankDepositMoves("world", 3, [
    {
      walletId: "wallet-a",
      stateId: "A",
      centralBankId: "US",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 30,
      netDepositLocal: -10,
    },
    {
      walletId: "wallet-b",
      stateId: "B",
      centralBankId: "US",
      currencyCode: "USD",
      localPerAnchor: 1,
      centralBankCashLocal: 30,
      netDepositLocal: -15,
    },
  ]);
  const closing = await settleHouseholdBankMoves(db, {
    worldEpoch: "world",
    turn: 3,
    planned,
    opening: { A: 20, B: 30 },
    stateForWallet: (wallet) => (wallet === "wallet-a" ? "A" : "B"),
    apply: producerMoveApplier(db, 3),
  });
  expect(closing).toEqual({ A: 10, B: 15 });
  expect(memory.collection("centralBanks").docs[0].externalBroadMoney).toBe(5);
  expect(memory.collection("producerEconomyAccounts").docs.map((row) => row.cash)).toEqual([
    10, 15,
  ]);
  expect(memory.collection("bankMoneyMoves").docs).toHaveLength(1);
});
