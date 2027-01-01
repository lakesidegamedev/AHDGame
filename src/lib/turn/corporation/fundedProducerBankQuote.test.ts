import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { getBankId } from "@/lib/centralBank/helpers";
import { startHouseholdBankQuote } from "./fundedProducerBankQuote";

it("prefetches untouched wallets and quotes funded wallets after their credits", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("producerEconomyAccounts", [
    { _id: "funded", cash: 0 },
    { _id: "stable", cash: 5 },
  ]);
  const accounts = memory.collection("producerEconomyAccounts");
  const find = accounts.find.bind(accounts);
  const started = Promise.withResolvers<void>();
  const reads = vi.spyOn(accounts, "find").mockImplementation((...args) => {
    const cursor = find(...args);
    started.resolve();
    return cursor;
  });
  const quote = startHouseholdBankQuote(db, {
    worldEpoch: "world",
    turn: 8,
    transfers: () =>
      ["funded", "stable"].map((walletId) => ({
        walletId,
        stateId: walletId,
        countryId: "US",
        currencyCode: "USD",
        netDepositAnchor: 10,
      })),
    centralBankCashLocalById: new Map([[getBankId("US"), 100]]),
    rateOf: () => 1,
    changingWalletIds: Promise.resolve(new Set(["funded"])),
  });

  await started.promise;
  expect(reads.mock.calls.map(([filter]) => filter)).toEqual([{ _id: { $in: ["stable"] } }]);
  await accounts.updateOne({ _id: "funded" }, { $inc: { cash: 7 } });

  const moves = await quote();
  expect(moves.map((move) => [move.legs[0]?.filter?._id, move.legs[0]?.amount])).toEqual([
    ["funded", 7],
    ["stable", 5],
  ]);
});

it("throws when rateOf returns a non-finite or non-positive rate", async () => {
  const { db } = createTransactionalMemoryDb();
  const quote = startHouseholdBankQuote(db, {
    worldEpoch: "epoch",
    turn: 1,
    transfers: () => [
      {
        walletId: "w1",
        stateId: "TX",
        countryId: "US",
        currencyCode: "USD",
        netDepositAnchor: 100,
      },
    ],
    centralBankCashLocalById: new Map([[getBankId("US"), 500]]),
    rateOf: () => 0,
    changingWalletIds: Promise.resolve(new Set(["w1"])),
  });
  await expect(quote()).rejects.toThrow(/Invalid FX rate/);
});
