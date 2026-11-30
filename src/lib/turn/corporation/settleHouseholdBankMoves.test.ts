import { expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { householdBankDepositMoves } from "@/lib/market/producerMarket/liveFundingRules";
import { producerMoveApplier } from "./fundedProducerTurn";
import { settleHouseholdBankMoves } from "./settleHouseholdBankMoves";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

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
