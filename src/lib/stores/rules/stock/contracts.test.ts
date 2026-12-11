import { describe, expect, it } from "vitest";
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
});
