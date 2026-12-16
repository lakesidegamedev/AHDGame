import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { ObjectId } from "mongodb";
import { distributeConversionSpreadsBatch, executeMarketMakerTrade } from "./marketMaker";
import { runJournaledStep } from "@/lib/turn/corporation/resume/journal";
function setup() {
  const f = createTransactionalMemoryDb();
  f.memory.seed("centralBanks", [
    { _id: "US", forexRevenue: 0 },
    { _id: "JP", spreadFeeReserveBalances: { USD: 0 } },
  ]);
  return {
    ...f,
    fees: [{ fee: 100, fromCurrency: "USD" as const, toCurrency: "JPY" as const }],
    key: { key: "corporation-operating-fx:100", turn: 100 },
  };
}
it("rolls back a partially distributed bank batch and its receipt, then applies the frozen fee once", async () => {
  const f = setup(),
    banks = f.memory.collection("centralBanks"),
    bulk = banks.bulkWrite.bind(banks);
  vi.spyOn(banks, "bulkWrite").mockImplementationOnce(async (ops) => {
    await bulk(ops.slice(0, 1));
    throw new Error("interrupted bank fee distribution");
  });
  await expect(distributeConversionSpreadsBatch(f.db, f.fees, f.key)).rejects.toThrow(
    "interrupted bank fee distribution"
  );
  expect(banks.docs[0].forexRevenue).toBe(0);
  expect(f.memory.collection("bankMoneyMoves").docs).toHaveLength(0);
  await Promise.all([0, 1].map(() => distributeConversionSpreadsBatch(f.db, f.fees, f.key)));
  expect(banks.docs[0].forexRevenue).toBe(25);
  expect(banks.docs[1].spreadFeeReserveBalances).toEqual({ USD: 50 });
  expect(f.memory.collection("bankMoneyMoves").docs).toHaveLength(1);
  await distributeConversionSpreadsBatch(f.db, [{ ...f.fees[0], fee: 1000 }], f.key);
  expect(banks.docs[0].forexRevenue).toBe(25);
});
it.each([0, 1, 2])(
  "resumes after fee delivery but before the phase completion marker at resilience stage %s",
  async (stage) => {
    const f = setup(),
      context = { db: f.db, stage, turn: 100 };
    await expect(
      runJournaledStep(context, "conversionSpreads", "rerun", async () => {
        await distributeConversionSpreadsBatch(f.db, f.fees, f.key);
        throw new Error("interrupted phase completion");
      })
    ).rejects.toThrow("interrupted phase completion");
    await runJournaledStep(context, "conversionSpreads", "rerun", () =>
      distributeConversionSpreadsBatch(f.db, f.fees, f.key)
    );
    expect(f.memory.collection("centralBanks").docs[0].forexRevenue).toBe(25);
    expect(f.memory.collection("centralBanks").docs[1].spreadFeeReserveBalances).toEqual({
      USD: 50,
    });
  }
);

function manualTrade() {
  const f = setup();
  const characterId = new ObjectId();
  f.memory.seed("gameState", [{ _id: "current", isActive: true, currentTurn: 100 }]);
  f.memory.seed("characters", [
    { _id: characterId, currencyBalances: { personal: { USD: 1000 } } },
  ]);
  f.memory.seed("exchangeRates", [
    { _id: "US", countryId: "US", currencyCode: "USD", rate: 1 },
    { _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 1.75 },
  ]);
  const execute = (amount: number) =>
    executeMarketMakerTrade(f.db, {
      characterId,
      countryId: "US",
      fromCurrency: "USD",
      toCurrency: "JPY",
      amount,
      turn: 100,
      source: "manual",
    });
  const wallet = () => f.memory.collection("characters").docs[0].currencyBalances;
  return { ...f, execute, wallet };
}

it("floors the destination and rejects zero credit before changing a wallet", async () => {
  const f = manualTrade();
  expect(await f.execute(0.55)).toMatchObject({ success: false, toAmount: 0 });
  expect(f.wallet()).toEqual({ personal: { USD: 1000 } });
  expect(f.memory.collection("tradeHistory").docs).toHaveLength(0);

  const trade = await f.execute(1.009);
  expect(trade).toMatchObject({ success: true, fromAmount: 1, toAmount: 1, effectiveRate: 1.75 });
  expect(f.wallet()).toEqual({ personal: { USD: 999, JPY: 1 } });
  expect(f.memory.collection("tradeHistory").docs[0]).toMatchObject({
    amount: 1,
    receivedAmount: 1,
  });
});

it("rejects a conversion when the source wallet cannot represent the debit", async () => {
  const f = manualTrade();
  const wallet = { personal: { USD: 2 ** 54 } };
  await f.memory.collection("characters").updateOne({}, { $set: { currencyBalances: wallet } });

  expect(await f.execute(1)).toMatchObject({ success: false });
  expect(f.wallet()).toEqual(wallet);
  expect(f.memory.collection("tradeHistory").docs).toHaveLength(0);
});

it.each(["history", "bank fees"])(
  "rolls back a manual conversion on %s failure",
  async (failure) => {
    const f = manualTrade();
    const banks = f.memory.collection("centralBanks");
    const history = f.memory.collection("tradeHistory");
    if (failure === "history") {
      vi.spyOn(history, "insertOne").mockRejectedValueOnce(new Error("settlement write failed"));
    } else {
      const update = banks.updateOne.bind(banks);
      vi.spyOn(banks, "updateOne")
        .mockImplementationOnce(update)
        .mockRejectedValueOnce(new Error("settlement write failed"));
    }
    await expect(f.execute(1000)).rejects.toThrow("settlement write failed");
    expect(f.wallet()).toEqual({ personal: { USD: 1000 } });
    expect(history.docs).toHaveLength(0);
    expect(banks.docs).toEqual([
      expect.objectContaining({ _id: "US", forexRevenue: 0 }),
      expect.objectContaining({ _id: "JP", spreadFeeReserveBalances: { USD: 0 } }),
    ]);
  }
);

it("checks the game pause inside the manual trade transaction", async () => {
  const f = manualTrade();
  await f.memory
    .collection("gameState")
    .updateOne({ _id: "current" }, { $set: { isActive: false } });
  await expect(f.execute(1000)).rejects.toMatchObject({ status: 409 });
  expect(f.wallet()).toEqual({ personal: { USD: 1000 } });
  expect(f.memory.collection("tradeHistory").docs).toHaveLength(0);
});
