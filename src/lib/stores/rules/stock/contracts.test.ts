import { describe, expect, it } from "vitest";
import { channelRowReconciles, householdChannelLedger } from "./channelLedger";
import {
  clearWholesaleWithSuppliers,
  contractVolumeCap,
  evaluateNppContractOffer,
  type SupplyContract,
  type WholesaleSupplier,
} from "./contracts";

const supplier = (
  patch: Partial<WholesaleSupplier> & Pick<WholesaleSupplier, "id">
): WholesaleSupplier => ({
  name: patch.id,
  good: "consumer_goods",
  outputUnits: 500,
  askPrice: 1,
  unitCost: 0.6,
  sellToRetailPool: true,
  ...patch,
});

describe("contractVolumeCap", () => {
  it("handles both fixed unit caps and output share caps", () => {
    const fixed: SupplyContract = {
      id: "c1",
      supplierId: "s1",
      buyerStoreId: "b1",
      good: "consumer_goods",
      volumeMode: "fixed_units",
      volumeValue: 200,
      priceOffset: -0.05,
    };
    const share: SupplyContract = { ...fixed, volumeMode: "output_share", volumeValue: 0.6 };
    expect(contractVolumeCap(fixed, 500)).toBe(200);
    expect(contractVolumeCap(share, 500)).toBe(300);
  });
});

describe("clearWholesaleWithSuppliers", () => {
  it("routes bilateral contracts ahead of the open pool at the agreed discount", () => {
    const res = clearWholesaleWithSuppliers({
      good: "consumer_goods",
      marketPrice: 1,
      suppliers: [supplier({ id: "apex" }), supplier({ id: "rival" })],
      contracts: [
        {
          id: "c1",
          supplierId: "apex",
          buyerStoreId: "walmart",
          good: "consumer_goods",
          volumeMode: "output_share",
          volumeValue: 1,
          priceOffset: -0.05,
        },
      ],
      directUnits: { "a|consumer_goods": 100 },
      orders: [
        { storeId: "walmart", ownerId: "ow", good: "consumer_goods", units: 400, bidCeiling: 1.3 },
        { storeId: "kroger", ownerId: "ok", good: "consumer_goods", units: 200, bidCeiling: 1.3 },
      ],
    });
    const apex = res.suppliers.find((s) => s.supplierId === "apex")!;
    const rival = res.suppliers.find((s) => s.supplierId === "rival")!;
    const contractedFill = res.fills.find((f) => f.channel === "contract")!;
    expect(contractedFill.units).toBeCloseTo(400);
    expect(contractedFill.unitCost).toBeCloseTo(0.95);
    expect(apex.sellThrough).toBeGreaterThan(rival.sellThrough + 0.3);
    expect(apex.profit).toBeGreaterThan(rival.profit);
  });

  it("keeps DTC-only suppliers out of retail pool orders without giving them priority on direct orders", () => {
    const res = clearWholesaleWithSuppliers({
      good: "consumer_goods",
      marketPrice: 1,
      suppliers: [
        supplier({ id: "dtc", sellToRetailPool: false, outputUnits: 400 }),
        supplier({ id: "pool", sellToRetailPool: true, outputUnits: 400 }),
      ],
      contracts: [],
      directUnits: { "a|consumer_goods": 80 },
      orders: [
        { storeId: "walmart", ownerId: "ow", good: "consumer_goods", units: 350, bidCeiling: 1.3 },
      ],
    });
    const dtc = res.suppliers.find((s) => s.supplierId === "dtc")!;
    const pool = res.suppliers.find((s) => s.supplierId === "pool")!;
    expect(dtc.openPoolUnits).toBe(0);
    expect(dtc.directHouseholdUnits).toBeCloseTo(40);
    expect(pool.directHouseholdUnits).toBeCloseTo(40);
    expect(pool.openPoolUnits).toBeCloseTo(350);
    expect(pool.sellThrough).toBeGreaterThan(dtc.sellThrough * 8);
  });

  it("buys cheapest open-pool ask before pricier asks", () => {
    const res = clearWholesaleWithSuppliers({
      good: "consumer_goods",
      marketPrice: 1,
      suppliers: [
        supplier({ id: "cheap", askPrice: 0.9, outputUnits: 300 }),
        supplier({ id: "dear", askPrice: 1.1, outputUnits: 300 }),
      ],
      contracts: [],
      directUnits: {},
      orders: [
        { storeId: "walmart", ownerId: "ow", good: "consumer_goods", units: 300, bidCeiling: 1.3 },
      ],
    });
    expect(res.suppliers.find((s) => s.supplierId === "cheap")?.sellThrough).toBeCloseTo(1);
    expect(res.suppliers.find((s) => s.supplierId === "dear")?.sellThrough).toBe(0);
  });

  it("fills cheaper bilateral contracts ahead of pricier ones for the same buyer", () => {
    const res = clearWholesaleWithSuppliers({
      good: "consumer_goods",
      marketPrice: 1,
      suppliers: [supplier({ id: "apex" }), supplier({ id: "rival" })],
      contracts: [
        {
          id: "a-dear",
          supplierId: "apex",
          buyerStoreId: "walmart",
          good: "consumer_goods",
          volumeMode: "output_share",
          volumeValue: 1,
          priceOffset: -0.05,
        },
        {
          id: "z-cheap",
          supplierId: "rival",
          buyerStoreId: "walmart",
          good: "consumer_goods",
          volumeMode: "output_share",
          volumeValue: 1,
          priceOffset: -0.1,
        },
      ],
      directUnits: {},
      orders: [
        { storeId: "walmart", ownerId: "ow", good: "consumer_goods", units: 300, bidCeiling: 1.3 },
      ],
    });
    const rival = res.suppliers.find((s) => s.supplierId === "rival")!;
    const apex = res.suppliers.find((s) => s.supplierId === "apex")!;
    expect(rival.contractedUnits).toBeCloseTo(300);
    expect(apex.contractedUnits).toBe(0);
  });

  it("pools corporate-wide supply contracts pro rata across all stores owned by a national chain", () => {
    const res = clearWholesaleWithSuppliers({
      good: "food",
      marketPrice: 1,
      suppliers: [supplier({ id: "megafarm", good: "food", outputUnits: 1000 })],
      contracts: [
        {
          id: "c-aldi",
          supplierId: "megafarm",
          buyerOwnerId: "owner-aldi",
          good: "food",
          volumeMode: "output_share",
          volumeValue: 1,
          priceOffset: -0.08,
        },
      ],
      directUnits: {},
      orders: [
        { storeId: "aldi_wy", ownerId: "owner-aldi", good: "food", units: 200, bidCeiling: 1.5 },
        { storeId: "aldi_tx", ownerId: "owner-aldi", good: "food", units: 400, bidCeiling: 1.5 },
        { storeId: "aldi_mt", ownerId: "owner-aldi", good: "food", units: 200, bidCeiling: 1.5 },
        { storeId: "boutique_wy", ownerId: "owner-wy", good: "food", units: 200, bidCeiling: 1.5 },
      ],
    });
    const aldiFills = res.fills.filter((f) => f.channel === "contract");
    expect(aldiFills).toHaveLength(3);
    expect(aldiFills.reduce((n, f) => n + f.units, 0)).toBeCloseTo(800);
    expect(aldiFills.every((f) => Math.abs(f.unitCost - 0.92) < 1e-6)).toBe(true);
    expect(res.fills.find((f) => f.storeId === "boutique_wy")?.channel).toBe("open_pool");
  });

  it("reconciles buyer cash and supplier revenue when supplier asks differ from wholesale reference price", () => {
    const wholesale = { food: 1, consumer_goods: 1, electronics: 1 };
    const channelRow = {
      stateId: "a",
      good: "food" as const,
      budget: 100,
      storeSpend: 0,
      directBudget: 100,
      directSpendWanted: 60,
      frictionKept: 40,
    };

    // Ask above wholesale reference (2.0 vs 1.0): household spends 60, gets 30 units, supplier books 60.
    const highAsk = clearWholesaleWithSuppliers({
      good: "food",
      marketPrice: 1,
      suppliers: [supplier({ id: "dear", good: "food", outputUnits: 100, askPrice: 2 })],
      contracts: [],
      directSpendWanted: { "a|food": 60 },
      orders: [],
    });
    expect(highAsk.directCashSpent["a|food"]).toBeCloseTo(60);
    expect(highAsk.directUnitsBought["a|food"]).toBeCloseTo(30);
    expect(highAsk.suppliers[0].revenue).toBeCloseTo(60);
    const highLedger = householdChannelLedger({
      channels: [channelRow],
      storeUnits: {},
      directFill: highAsk.directFill,
      directCashSpent: highAsk.directCashSpent,
      directUnitsBought: highAsk.directUnitsBought,
      wholesale,
    })[0];
    expect(channelRowReconciles(highLedger)).toBe(true);
    expect(highLedger.directSpend).toBeCloseTo(60);
    expect(highLedger.frictionKept).toBeCloseTo(40);
    expect(highLedger.shortageKept).toBeCloseTo(0);
    expect(highLedger.directUnits).toBeCloseTo(30);

    // Ask below wholesale reference (0.5 vs 1.0): household spends 60, gets 120 units, supplier books 60.
    const lowAsk = clearWholesaleWithSuppliers({
      good: "food",
      marketPrice: 1,
      suppliers: [supplier({ id: "cheap", good: "food", outputUnits: 200, askPrice: 0.5 })],
      contracts: [],
      directSpendWanted: { "a|food": 60 },
      orders: [],
    });
    expect(lowAsk.directCashSpent["a|food"]).toBeCloseTo(60);
    expect(lowAsk.directUnitsBought["a|food"]).toBeCloseTo(120);
    expect(lowAsk.suppliers[0].revenue).toBeCloseTo(60);
    const lowLedger = householdChannelLedger({
      channels: [channelRow],
      storeUnits: {},
      directFill: lowAsk.directFill,
      directCashSpent: lowAsk.directCashSpent,
      directUnitsBought: lowAsk.directUnitsBought,
      wholesale,
    })[0];
    expect(channelRowReconciles(lowLedger)).toBe(true);
    expect(lowLedger.directSpend).toBeCloseTo(60);
    expect(lowLedger.directUnits).toBeCloseTo(120);

    // Multi-tier asks: $20 clears 40 units at 0.5, remaining $40 clears 20 units at 2.0 (total $60, 60 units).
    const tiered = clearWholesaleWithSuppliers({
      good: "food",
      marketPrice: 1,
      suppliers: [
        supplier({ id: "tier1", good: "food", outputUnits: 40, askPrice: 0.5 }),
        supplier({ id: "tier2", good: "food", outputUnits: 100, askPrice: 2 }),
      ],
      contracts: [],
      directSpendWanted: { "a|food": 60 },
      orders: [],
    });
    expect(tiered.directCashSpent["a|food"]).toBeCloseTo(60);
    expect(tiered.directUnitsBought["a|food"]).toBeCloseTo(60);
    expect(tiered.suppliers.reduce((n, s) => n + s.revenue, 0)).toBeCloseTo(60);
  });

  it("splits shortages pro rata between direct and retail by default, and honors explicit priority modes", () => {
    const orders = [
      { storeId: "s1", ownerId: "o1", good: "food" as const, units: 100, bidCeiling: 1.5 },
    ];
    const namedProRata = clearWholesaleWithSuppliers({
      good: "food",
      marketPrice: 1,
      suppliers: [supplier({ id: "farm", good: "food", outputUnits: 100, askPrice: 1 })],
      contracts: [],
      directSpendWanted: { "a|food": 100 },
      orders,
    });
    expect(namedProRata.directFillRate).toBeCloseTo(0.5);
    expect(namedProRata.retailFillRate).toBeCloseTo(0.5);
    expect(namedProRata.marketFill).toBeCloseTo(0.5);
    expect(namedProRata.directUnitsBought["a|food"]).toBeCloseTo(50);
    expect(namedProRata.fills[0].units).toBeCloseTo(50);

    const directFirst = clearWholesaleWithSuppliers({
      good: "food",
      marketPrice: 1,
      suppliers: [supplier({ id: "farm", good: "food", outputUnits: 100, askPrice: 1 })],
      contracts: [],
      directSpendWanted: { "a|food": 100 },
      orders,
      openPoolPriority: "direct_first",
    });
    expect(directFirst.directFillRate).toBeCloseTo(1);
    expect(directFirst.retailFillRate).toBeCloseTo(0);

    const retailFirst = clearWholesaleWithSuppliers({
      good: "food",
      marketPrice: 1,
      suppliers: [supplier({ id: "farm", good: "food", outputUnits: 100, askPrice: 1 })],
      contracts: [],
      directSpendWanted: { "a|food": 100 },
      orders,
      openPoolPriority: "retail_first",
    });
    expect(retailFirst.directFillRate).toBeCloseTo(0);
    expect(retailFirst.retailFillRate).toBeCloseTo(1);
  });
});

describe("evaluateNppContractOffer", () => {
  it("accepts a glut discount when it boosts supplier profit and rejects when already sold out", () => {
    const accept = evaluateNppContractOffer({
      role: "supplier",
      beforeProfit: 200,
      afterProfit: 280,
      beforeSellThrough: 0.72,
      afterSellThrough: 1,
      priceOffset: -0.05,
    });
    expect(accept.accepted).toBe(true);

    const rejectSoldOut = evaluateNppContractOffer({
      role: "supplier",
      beforeProfit: 350,
      afterProfit: 310,
      beforeSellThrough: 1,
      afterSellThrough: 1,
      priceOffset: -0.05,
    });
    expect(rejectSoldOut.accepted).toBe(false);
    expect(rejectSoldOut.suggestedPriceOffset).toBeGreaterThan(0);

    const rejectSteep = evaluateNppContractOffer({
      role: "supplier",
      beforeProfit: 200,
      afterProfit: 170,
      beforeSellThrough: 0.72,
      afterSellThrough: 1,
      priceOffset: -0.15,
    });
    expect(rejectSteep.accepted).toBe(false);
    expect(rejectSteep.suggestedPriceOffset).toBeCloseTo(-0.1);
  });

  it("evaluates buyer offers on buyer profit and supply reliability rather than seller sell-through", () => {
    // At market price with 0 profit delta and full open-pool fill, buyer rejects even if seller sell-through rises.
    const buyerNoBenefit = evaluateNppContractOffer({
      role: "buyer",
      beforeProfit: 250,
      afterProfit: 250,
      beforeSellThrough: 0.86,
      afterSellThrough: 0.92,
      beforeFillRate: 1,
      afterFillRate: 1,
      priceOffset: 0,
    });
    expect(buyerNoBenefit.accepted).toBe(false);
    expect(buyerNoBenefit.reason.toLowerCase()).not.toContain("sell-through");

    // When a market-price contract resolves a buyer restock shortage, buyer accepts with a reliability reason.
    const buyerShortageRelief = evaluateNppContractOffer({
      role: "buyer",
      beforeProfit: 250,
      afterProfit: 250,
      beforeFillRate: 0.7,
      afterFillRate: 1,
      priceOffset: 0,
    });
    expect(buyerShortageRelief.accepted).toBe(true);
    expect(buyerShortageRelief.reason.toLowerCase()).toContain("reliability");

    // A supplier with zero profit delta still accepts when the contract materially lifts supplier sell-through.
    const supplierSellThrough = evaluateNppContractOffer({
      role: "supplier",
      beforeProfit: 100,
      afterProfit: 100,
      beforeSellThrough: 0.7,
      afterSellThrough: 0.95,
      priceOffset: -0.03,
    });
    expect(supplierSellThrough.accepted).toBe(true);
    expect(supplierSellThrough.reason.toLowerCase()).toContain("sell-through");
  });
});
