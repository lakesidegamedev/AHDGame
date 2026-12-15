import { ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import { outputOfferId } from "@/lib/market/producerMarket/productionInputOrders";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/producerQuotes";
import { settleStoreSales } from "@/lib/market/producerMarket/storeSalesRules";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { buildStockStoreLedgerView } from "./rules/stock/liveAdapter";
import type { RetailSectorStockState } from "./rules/stock/sectorConfig";
import { runStockRetailTurnFromFundedSettlement } from "./stockRetailTurn";

it("keeps the last complete preview per country until a failed store write succeeds on retry", async () => {
  const producer = new ObjectId();
  const supplier = new ObjectId();
  const stores = ["CA", "ON", "ON"].map((stateId) => ({
    storeId: new ObjectId().toString(),
    accountId: new ObjectId().toString(),
    stateId,
    capacityValue: 100,
  }));
  const countries = new Map([
    ["CA", "US"],
    ["ON", "CA"],
  ]);
  const orders = [...countries].map(([stateId, countryId]) => ({
    id: stateId,
    accountId: JSON.stringify([
      "world",
      "households",
      countryId,
      stateId,
      countryId === "CA" ? "CAD" : "USD",
    ]),
    stateId,
    countryId,
    commodity: "food" as const,
    book: "world",
    units: countryId === "US" ? 12 : 20,
    maximumUnitPrice: 2,
    storeRouted: true as const,
  }));
  const receipt: ProducerTradeReceipt = {
    turn: 8,
    tradeCount: 2,
    offers: [
      {
        id: outputOfferId(producer.toString(), "food"),
        accountId: supplier.toString(),
        commodity: "food",
        book: "world",
        countryId: "US",
        units: 32,
        unitPrice: 2,
      },
    ],
    orders,
    fills: orders.map((o) => ({ orderId: o.id, units: o.units, unitPrice: 2, kind: "sale" })),
  };
  const storeSales = settleStoreSales({
    markup: 0.4,
    orders,
    results: new Map(orders.map((o) => [o.id, { deliveredUnits: o.units, cost: o.units * 2 }])),
    householdAccountIds: new Set(orders.map((o) => o.accountId)),
    stores,
    coverageByState: {},
  });
  const booked = structuredClone(storeSales);

  function scenario() {
    const { memory, db } = createTransactionalMemoryDb();
    const sectors = memory.seed("corporateSectors", [
      ...stores.map((store) => ({
        _id: new ObjectId(store.storeId),
        corporationId: new ObjectId(store.accountId),
        countryId: countries.get(store.stateId),
        stateId: store.stateId,
        sectorType: "retail",
        capitalStock: 100,
        retailConfig: { range: ["food"] },
      })),
      { _id: producer, corporationId: supplier, countryId: "US", sectorType: "agriculture" },
    ]);
    const run = (turn: number) =>
      runStockRetailTurnFromFundedSettlement({
        db,
        turn,
        worldEpoch: "world",
        config: { retailV2Enabled: true },
        storeSales,
        tradeReceipt: { ...receipt, turn },
        clearingPrices: { food: 2 },
        stateCountryByStateId: countries,
      });
    const stocks = () =>
      stores.map((_, i) => sectors.docs[i].retailStockState as RetailSectorStockState);
    const previews = () =>
      stocks().map(({ turn, lastLedger }) =>
        buildStockStoreLedgerView({ turn, ledger: lastLedger!, turnsPerDay: 24 })
      );
    return { sectors, run, stocks, previews };
  }

  const clean = scenario();
  const interrupted = scenario();
  await clean.run(8);
  await interrupted.run(8);
  const previous = interrupted.previews();
  const opening = structuredClone(interrupted.stocks());
  const expected = await clean.run(9);
  expect(expected.byCountry.US.channels.find((c) => c.good === "food")?.budget).toBeCloseTo(33.6);
  expect(expected.byCountry.CA.channels.find((c) => c.good === "food")?.budget).toBeCloseTo(56);
  expect(clean.previews().every((p) => p.unitsSoldDaily > 0)).toBe(true);

  const update = interrupted.sectors.updateOne.bind(interrupted.sectors);
  const fault = vi
    .spyOn(interrupted.sectors, "updateOne")
    .mockImplementation(async (filter, ...rest) => {
      if (String(filter._id) === stores[2].storeId) throw new Error("interrupted store write");
      return update(filter, ...rest);
    });
  await expect(interrupted.run(9)).rejects.toThrow("interrupted store write");
  expect(fault).toHaveBeenCalledTimes(3);
  fault.mockRestore();

  expect(interrupted.stocks()[0]).toEqual(clean.stocks()[0]);
  expect(interrupted.stocks().slice(1)).toEqual(opening.slice(1));
  expect(interrupted.previews()).toEqual([clean.previews()[0], previous[1], previous[2]]);
  const retry = await interrupted.run(9);
  expect(retry.updatedSectors).toBe(2);
  expect(retry.byCountry).toEqual({ CA: expected.byCountry.CA });
  expect(interrupted.stocks()).toEqual(clean.stocks());
  expect(interrupted.previews()).toEqual(clean.previews());
  expect(await interrupted.run(9)).toEqual({ byCountry: {}, updatedSectors: 0 });
  expect(interrupted.stocks()).toEqual(clean.stocks());
  expect(storeSales).toEqual(booked);
});
