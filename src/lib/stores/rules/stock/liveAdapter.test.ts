import { resolveCompetitionScopePolicy } from "@/lib/politicalEconomy/rules/retailPolicyBridge";
import { describe, expect, it } from "vitest";
import {
  applyStockRetailTurn,
  buildStockStoreLedgerView,
  resolveRetailV2Phase,
} from "./liveAdapter";

describe("liveAdapter", () => {
  it("returns null when Retail V2 is off and activates immediately (100% stock share) when enabled", () => {
    expect(resolveRetailV2Phase({ retailV2Enabled: false }, 10)).toBeNull();
    expect(resolveRetailV2Phase(undefined, 10)).toBeNull();
    const active = resolveRetailV2Phase({ retailV2Enabled: true }, 10);
    expect(active).not.toBeNull();
    expect(active?.active).toBe(false);
    expect(active?.stockShare).toBe(1);
    expect(active?.legacyShare).toBe(0);
  });

  it.each([false, true])("reconciles stores with scope costs enabled %s", (enabled) => {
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
          ownerDistinctSectorTypes: enabled ? 1 : undefined,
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
          ownerDistinctSectorTypes: enabled ? 6 : undefined,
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
      config: { retailV2Enabled: true, politicalEconomyV2Enabled: true },
      // Strict competition law charges even a two-sector business, but only with scope costs on.
      policy: { scopePolicy: resolveCompetitionScopePolicy(4, 100) },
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
    if (!enabled) {
      expect(ecomLedger.scopeAdjustment).toBe(0);
      expect(res.ledgerBySectorId["s-local"]!.scopeAdjustment).toBe(0);
    }
    const rowSum = view.rows.reduce((sum, r) => sum + r.value, 0);
    expect(rowSum).toBeCloseTo(view.operatingProfit, 6);
    expect(view.operatingProfit).toBeCloseTo(ecomLedger.profit * 24, 6);
    expect(view.rows.some((r) => r.key === "scope" && r.value < 0)).toBe(enabled);
    expect(view.rows.some((r) => r.key === "interstate_freight" && r.value < 0)).toBe(true);

    const localView = buildStockStoreLedgerView({
      turn: 10,
      turnsPerDay: 24,
      ledger: res.ledgerBySectorId["s-local"]!,
    });
    expect(localView.rows.some((r) => r.key === "scope" && r.value > 0)).toBe(enabled);
  });
});
