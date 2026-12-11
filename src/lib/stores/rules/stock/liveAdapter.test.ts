import { describe, expect, it } from "vitest";
import {
  applyStockRetailTurn,
  buildStockStoreLedgerView,
  resolveRetailRolloutPhase,
} from "./liveAdapter";

describe("liveAdapter", () => {
  it("returns null rollout phase when stockRetailStage is off and ramps over 48-96 turns when enabled", () => {
    expect(resolveRetailRolloutPhase({ stockRetailStage: 0 }, 10)).toBeNull();
    const mid = resolveRetailRolloutPhase(
      { stockRetailStage: 1, stockRetailStartTurn: 100, stockRetailDurationTurns: 72 },
      136
    );
    expect(mid?.active).toBe(true);
    expect(mid?.stockShare).toBeCloseTo(0.5);
    expect(mid?.legacyShare).toBeCloseTo(0.5);
  });

  it("runs a live multi-store turn with routed contracts, freight demand, and reconciled ledger rows", () => {
    const res = applyStockRetailTurn({
      worldEpoch: "ep-1",
      turn: 10,
      stateIds: ["ca", "nv"],
      sectors: [
        {
          sectorId: "s-local",
          corporationId: "c-local",
          stateId: "ca",
          strategyId: "brick_mortar",
          capacityUnits: 400,
          retailConfig: { range: ["food"], pricingMode: "auto" },
          ownerDistinctSectorTypes: 1,
          retailStockState: {
            worldEpoch: "ep-1",
            turn: 9,
            shelves: { food: { units: 400, averageCost: 1 } },
            expectedSales: { food: 200 },
            referenceWholesale: { food: 1 },
            lastOrder: { food: 200 },
            memory: {},
          },
        },
        {
          sectorId: "s-ecom",
          corporationId: "c-ecom",
          stateId: "ca",
          strategyId: "ecommerce_fulfillment",
          capacityUnits: 300,
          retailConfig: { range: ["consumer_goods", "electronics"], pricingMode: "auto" },
          ownerDistinctSectorTypes: 6,
          retailStockState: {
            worldEpoch: "ep-1",
            turn: 9,
            shelves: {
              consumer_goods: { units: 600, averageCost: 1 },
              electronics: { units: 300, averageCost: 1 },
            },
            expectedSales: { consumer_goods: 120, electronics: 60 },
            referenceWholesale: { consumer_goods: 1, electronics: 1 },
            lastOrder: { consumer_goods: 120, electronics: 60 },
            memory: {},
          },
        },
      ],
      budgets: {
        ca: { food: 600, consumer_goods: 400, electronics: 200 },
        nv: { food: 200, consumer_goods: 150, electronics: 80 },
      },
      wholesale: { food: 1, consumer_goods: 1, electronics: 1 },
      inputPrices: {
        real_estate_services: 1,
        energy: 1,
        freight: 1,
        advertising: 1,
        plastics: 1,
        software: 1,
        network_services: 1,
        electronics: 1,
        financial_services: 1,
        construction_services: 1,
        vehicles: 1,
      },
      inputAvailability: {},
      suppliers: [
        {
          id: "farm-1",
          name: "Valley Farms",
          good: "food",
          outputUnits: 500,
          askPrice: 1,
          unitCost: 0.65,
          sellToRetailPool: true,
        },
        {
          id: "plant-1",
          name: "Apex Goods",
          good: "consumer_goods",
          outputUnits: 500,
          askPrice: 1,
          unitCost: 0.62,
          sellToRetailPool: true,
        },
        {
          id: "fab-1",
          name: "Silicon Works",
          good: "electronics",
          outputUnits: 300,
          askPrice: 1,
          unitCost: 0.6,
          sellToRetailPool: true,
        },
      ],
      contracts: [
        {
          id: "c-1",
          supplierId: "plant-1",
          buyerOwnerId: "c-ecom",
          good: "consumer_goods",
          volumeMode: "output_share",
          volumeValue: 1,
          priceOffset: -0.05,
        },
      ],
      rollout: { stockRetailStage: 1 },
    });

    expect(res.reconciled).toBe(true);
    expect(res.freightSummary.totalUnits).toBeGreaterThan(0);
    expect(res.freightUnitsByState.ca.interstateUnits).toBeGreaterThan(0);

    // Reconciliation check: visible display rows sum strictly to operatingProfit (and raw ledger.profit).
    const ecomLedger = res.ledgerBySectorId["s-ecom"]!;
    const view = buildStockStoreLedgerView({
      turn: 10,
      turnsPerDay: 24,
      ledger: ecomLedger,
    });
    const rowSum = view.rows.reduce((sum, r) => sum + r.value, 0);
    expect(rowSum).toBeCloseTo(view.operatingProfit, 6);
    expect(view.operatingProfit).toBeCloseTo(ecomLedger.profit * 24, 6);
    expect(view.rows.some((r) => r.key === "scope" && r.value < 0)).toBe(true);
    expect(view.rows.some((r) => r.key === "interstate_freight" && r.value < 0)).toBe(true);

    const localView = buildStockStoreLedgerView({
      turn: 10,
      turnsPerDay: 24,
      ledger: res.ledgerBySectorId["s-local"]!,
    });
    expect(localView.rows.some((r) => r.key === "scope" && r.value > 0)).toBe(true);
  });
});
