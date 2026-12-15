import { ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { backgroundOfferId } from "@/lib/market/producerMarket/backgroundTradeRules";
import {
  wideEconomyFillBook,
  wideEconomyOfferId,
} from "@/lib/market/producerMarket/wideEconomyRules";
import { outputOfferId } from "@/lib/market/producerMarket/productionInputOrders";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/producerQuotes";
import { settleStoreSales } from "@/lib/market/producerMarket/storeSalesRules";
import { logger } from "@/lib/observability/logger";
import { assortmentProfile } from "./rules/stock/assortment";
import { RETAIL_SPOILAGE_PER_TURN } from "./rules/stock/strategies";
import type { RetailSectorStockState } from "./rules/stock/sectorConfig";
import { runStockRetailTurnFromFundedSettlement } from "./stockRetailTurn";

// Reduced from the observed paths. No individual seller is recorded on the pooled fill.
function fixture(capacities = [1, 3]) {
  const { db, memory } = createTransactionalMemoryDb();
  const household = JSON.stringify(["world", "households", "US", "CA", "USD"]);
  const product = { commodity: "food", book: "world" };
  const producers = [100, undefined, 900].map((units, i) => ({
    _id: new ObjectId(),
    corporationId: new ObjectId(),
    sectorType: "agriculture",
    countryId: i === 1 ? "CA" : "US",
    ...(units ? { outputUnitsByCommodity: { food: units } } : {}),
  }));
  const stores = capacities.map((capacityValue) => ({
    storeId: new ObjectId().toString(),
    accountId: new ObjectId().toString(),
    stateId: "CA",
    capacityValue,
  }));
  memory.seed("corporateSectors", [
    ...stores.map((s) => ({
      _id: new ObjectId(s.storeId),
      corporationId: new ObjectId(s.accountId),
      stateId: s.stateId,
      countryId: "US",
      sectorType: "retail",
      capitalStock: 100,
      retailConfig: { range: ["food"] },
    })),
    ...producers,
  ]);
  const receipt: ProducerTradeReceipt = {
    turn: 8,
    tradeCount: 6,
    offers: producers.map((p, i) => ({
      ...product,
      id: outputOfferId(p._id.toString(), "food"),
      accountId: p.corporationId.toString(),
      countryId: p.countryId,
      units: i === 1 ? 60 : 20,
      unitPrice: i === 2 ? 3 : 2,
    })),
    orders: [
      {
        ...product,
        id: "via-store",
        accountId: household,
        stateId: "CA",
        countryId: "US",
        units: 12,
        maximumUnitPrice: 2,
        storeRouted: true,
      },
      {
        ...product,
        id: "direct",
        accountId: household,
        stateId: "CA",
        countryId: "US",
        units: 4,
        maximumUnitPrice: 2,
      },
      {
        ...product,
        id: "factory",
        accountId: new ObjectId().toString(),
        units: 8,
        maximumUnitPrice: 2,
      },
    ],
    fills: [
      { orderId: "via-store", kind: "sale", units: 12, unitPrice: 2 },
      { orderId: "direct", kind: "sale", units: 4, unitPrice: 2 },
      { orderId: "factory", kind: "sale", units: 8, unitPrice: 2 },
    ],
  };
  function prepare(tradeReceipt: ProducerTradeReceipt, price: number) {
    const turn = tradeReceipt.turn;
    const storeSales = settleStoreSales({
      markup: 0.4,
      orders: tradeReceipt.orders,
      results: new Map(
        tradeReceipt.fills.map((f) => [
          f.orderId,
          { deliveredUnits: f.units, cost: f.units * f.unitPrice },
        ])
      ),
      householdAccountIds: new Set([household]),
      stores,
      coverageByState: {},
    });
    const run = (retailV2Enabled = true) =>
      runStockRetailTurnFromFundedSettlement({
        db,
        worldEpoch: "world",
        turn,
        config: { retailV2Enabled },
        storeSales,
        tradeReceipt,
        clearingPrices: { food: price },
        stateCountryByStateId: new Map([["CA", "US"]]),
      });
    return { run, storeSales, receipt: tradeReceipt };
  }
  return { ...prepare(receipt, 2), producers, memory, prepare };
}

describe("paid deliveries in the retail preview", () => {
  it("tracks the pooled sale to the destination and splits booked receipts by store capacity", async () => {
    const { run, storeSales, producers, receipt } = fixture();
    const before = structuredClone({ receipt, storeSales });
    expect(storeSales.channels[0]).toMatchObject({
      storeUnits: 12,
      storeValue: 24,
      directUnits: 4,
      directValue: 8,
    });
    expect(storeSales.stores.map((s) => s.goodsBoughtWholesale).sort((a, b) => a - b)).toEqual([
      6, 18,
    ]);
    expect(storeSales.transfers.reduce((n, t) => n + t.amount, 0)).toBeCloseTo(9.6);
    const result = await run();
    const us = result.byCountry.US;
    const units = producers.map(
      (p) => us.suppliers.find((s) => s.supplierId === p._id.toString() + ":food")?.outputUnits ?? 0
    );
    expect(units).toEqual([3, 9, 0]);
    expect(us.suppliers.reduce((n, s) => n + s.outputUnits, 0)).toBe(16);
    expect(us.suppliers.reduce((n, s) => n + s.openPoolUnits, 0)).toBeLessThanOrEqual(12);
    expect(us.reconciled).toBe(true);
    expect({ receipt, storeSales }).toEqual(before);
    expect((await run()).updatedSectors).toBe(0);
  });
  it("keeps the paid fractional background share in the destination pool without a company site", async () => {
    const { run, receipt, storeSales } = fixture();
    const id = backgroundOfferId("CA", "food");
    // Only 12 of the 80 offered units went through stores. The other orders
    // and unused supply must not become stock.
    receipt.offers[0].units = 15;
    Object.assign(receipt.offers[1], {
      id,
      accountId: JSON.stringify(["world", "backgroundEconomy", "CA", null, "CAD"]),
      units: 65,
    });
    const booked = structuredClone(storeSales);
    const { byCountry } = await run();
    const market = byCountry.US;
    const background = market.suppliers.find((s) => s.supplierId === id);
    expect(background).toMatchObject({
      outputUnits: 9.75,
      captiveUnits: 0,
      contractedUnits: 0,
    });
    expect(background!.openPoolUnits).toBeGreaterThan(0);
    expect(market.suppliers.reduce((n, s) => n + s.outputUnits, 0)).toBe(16);
    const bought = Object.values(market.ledgerBySectorId).reduce(
      (n, l) => n + (l.unitsBought.food ?? 0),
      0
    );
    expect(bought).toBeCloseTo(
      market.suppliers.reduce((n, s) => n + s.openPoolUnits, 0),
      10
    );
    expect(bought).toBeLessThanOrEqual(12);
    expect(market.reconciled).toBe(true);
    expect(storeSales).toEqual(booked);
    expect((await run()).updatedSectors).toBe(0);
  });

  it("carries fractional company and background restocks through a partial sale and a retry", async () => {
    const { memory, producers, receipt, prepare } = fixture([1]);
    const shop = () =>
      memory.collection("corporateSectors").docs[0].retailStockState as RetailSectorStockState;
    const backgroundId = backgroundOfferId("CA", "food");
    const company = receipt.offers[0];
    const background = {
      ...receipt.offers[1],
      id: backgroundId,
      accountId: JSON.stringify(["world", "backgroundEconomy", "CA", null, "CAD"]),
    };
    function delivery(turn: number, units: number, unitPrice: number) {
      const order = { ...receipt.orders[0], units, maximumUnitPrice: unitPrice };
      const tradeReceipt: ProducerTradeReceipt = {
        turn,
        tradeCount: 2,
        offers: [company, background].map((o) => ({ ...o, unitPrice })),
        orders: [order],
        fills: [{ orderId: order.id, kind: "sale", units, unitPrice }],
      };
      return prepare(tradeReceipt, unitPrice);
    }

    async function settle(turn: number, units: number, price: number) {
      const { run, storeSales, receipt: posted } = delivery(turn, units, price);
      const booked = structuredClone({ storeSales, posted });
      const result = await run();
      expect(result.updatedSectors).toBe(1);
      const { suppliers, channels, reconciled } = result.byCountry.US;
      expect(reconciled).toBe(true);
      expect(shop().turn).toBe(turn);
      const ledger = shop().lastLedger!;
      const shelf = shop().shelves.food!;
      const companyId = producers[0]._id.toString() + ":food";
      expect(suppliers).toHaveLength(2);
      let bought = 0;
      for (const [id, share] of [
        [companyId, 0.25],
        [backgroundId, 0.75],
      ] as const) {
        const source = suppliers.find((s) => s.supplierId === id)!;
        expect(source.outputUnits).toBeCloseTo(units * share, 10);
        expect(source.openPoolUnits).toBeGreaterThan(0);
        expect(Number.isInteger(source.openPoolUnits)).toBe(false);
        expect(source.openPoolUnits + source.directHouseholdUnits).toBeCloseTo(
          source.outputUnits,
          10
        );
        bought += source.openPoolUnits;
      }
      const channel = channels.find((c) => c.good === "food")!;
      expect(bought + channel.directUnits).toBeCloseTo(units, 10);
      expect(ledger.unitsBought.food).toBeCloseTo(bought, 10);
      expect(ledger.purchases).toBeCloseTo(bought * price, 10);
      expect(ledger.unitsSold.food ?? 0).toBeCloseTo(channel.storeUnits, 10);
      expect(ledger.salesRevenue).toBeCloseTo(channel.storeSpend, 10);
      expect(ledger.closingUnits.food).toBeCloseTo(shelf.units, 10);
      expect(ledger.closingStockValue).toBeCloseTo(shelf.units * shelf.averageCost, 10);

      const saved = structuredClone(shop());
      expect(await run()).toEqual({ byCountry: {}, updatedSectors: 0 });
      expect(shop()).toEqual(saved);
      expect({ storeSales, posted }).toEqual(booked);
      return { ledger, shelf, run };
    }

    const first = await settle(8, 8.5, 2);
    expect(first.ledger.openingStockValue).toBe(0);
    expect(first.ledger.unitsSold.food ?? 0).toBe(0);
    expect(first.ledger.unitsSpoiled.food ?? 0).toBe(0);
    expect(first.shelf.units).toBeCloseTo(first.ledger.unitsBought.food!, 10);
    expect(first.shelf.averageCost).toBeCloseTo(2, 10);

    const { ledger, shelf } = await settle(9, 1.75, 1.75);
    const opening = first.shelf.units;
    expect(ledger.openingUnits.food).toBeCloseTo(opening, 10);
    expect(ledger.openingStockValue).toBeCloseTo(first.ledger.closingStockValue, 10);
    const sold = ledger.unitsSold.food!;
    expect(sold).toBeGreaterThan(0);
    expect(sold).toBeLessThan(opening);
    // The standard food specialist sells first, spoils the remainder and then receives new stock.
    const spoiled =
      (opening - sold) * RETAIL_SPOILAGE_PER_TURN.food * assortmentProfile(1).spoilageMultiplier;
    expect(ledger.unitsSpoiled.food).toBeCloseTo(spoiled, 10);
    expect(ledger.spoilageWriteOff).toBeCloseTo(spoiled * 2, 10);
    expect(ledger.costOfGoodsSold).toBeCloseTo(sold * 2, 10);
    const retained = opening - sold - spoiled;
    expect(shelf.units).toBeCloseTo(retained + ledger.unitsBought.food!, 10);
    expect(shelf.averageCost).toBeCloseTo((retained * 2 + ledger.purchases) / shelf.units, 10);

    const latest = structuredClone(shop());
    expect((await first.run()).updatedSectors).toBe(0);
    expect(shop()).toEqual(latest);
  });

  it("does not turn a missing corporate site into a background seller", async () => {
    const { run, receipt } = fixture();
    receipt.offers[1].id = backgroundOfferId("CA", "food");
    const market = (await run()).byCountry.US;
    expect(market.suppliers.map((s) => s.outputUnits)).toEqual([3, 4]);
  });

  it("keeps a direct purchase out of restocking even if the shop wants that good", async () => {
    const { run, storeSales, receipt } = fixture();
    receipt.fills.shift();
    const spillBook = wideEconomyFillBook("world");
    const direct = receipt.orders[1];
    const units = 3.375;
    const price = 2;
    const fallback = {
      ...receipt.offers[0],
      id: wideEconomyOfferId("US", "food", "world"),
      book: spillBook,
      units,
      accountId: JSON.stringify(["world", "wideEconomy", "US", null, "USD"]),
    };
    receipt.offers = [...receipt.offers, fallback];
    direct.eligibleOfferIds = [receipt.offers[0].id];
    Object.assign(receipt.fills[0], { units, spillBook, sellerCountry: "US", buyerCountry: "US" });
    const channel = storeSales.channels[0];
    channel.directUnits = units;
    channel.directValue = units * price;
    channel.storeUnits = 0;
    channel.storeValue = 0;
    for (const s of storeSales.stores) {
      s.wholesaleByCommodity = {};
      s.goodsBoughtWholesale = 0;
      s.markupEarned = 0;
    }
    storeSales.transfers = [];
    const result = await run();
    expect(result.byCountry.US.suppliers).toMatchObject([
      { outputUnits: units, openPoolUnits: 0, captiveUnits: 0, contractedUnits: 0 },
    ]);
    for (const ledger of Object.values(result.byCountry.US.ledgerBySectorId))
      expect(ledger.unitsBought.food ?? 0).toBe(0);
  });

  it.each(["missing fill", "missing store receipt", "wrong turn"])(
    "skips the preview with a %s",
    async (failure) => {
      const { run, receipt, storeSales, memory } = fixture();
      if (failure === "missing fill") receipt.fills.shift();
      if (failure === "missing store receipt") storeSales.stores.pop();
      if (failure === "wrong turn") receipt.turn--;
      const log = vi.spyOn(logger, "error").mockImplementation(() => {});
      try {
        expect(await run()).toEqual({ byCountry: {}, updatedSectors: 0 });
        expect(log).toHaveBeenCalled();
        expect(memory.collection("corporateSectors").docs[0].retailStockState).toBeUndefined();
      } finally {
        log.mockRestore();
      }
    }
  );
  it("does no receipt work when disabled", async () => {
    const { run, receipt } = fixture();
    Object.defineProperty(receipt, "fills", {
      get() {
        throw new Error("disabled");
      },
    });
    expect(await run(false)).toEqual({ byCountry: {}, updatedSectors: 0 });
  });
});
