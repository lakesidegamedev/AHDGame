import { describe, expect, it } from "vitest";
import { channelRowReconciles, householdChannelLedger } from "./channelLedger";
import { stockUnitsReconcile, stockValueReconciles } from "./stockLedger";
import { storeInputAvailability, strategyRules } from "./strategies";
import {
  FIXED_COST_GRACE_SHARE,
  RETAIL_TRANSITION_DEFAULT_TURNS,
  retailTransitionPhase,
  settleLegacyPassThroughSlice,
  splitBudgetsForTransition,
  transitionRestockFloors,
} from "./transition";
import { receiveRestock, runShelfTurn } from "./turn";
import { DEFAULT_RETAIL_PARAMS, type StockedStore } from "./types";

const store = (id: string, cap: number, strategyId: StockedStore["strategyId"]): StockedStore => ({
  id,
  ownerId: `owner-${id}`,
  homeStateId: "a",
  strategyId,
  capacityUnits: cap,
  range: ["food", "consumer_goods"],
  pricing: { basis: "average_cost", blanketMarkup: 0.2 },
  shelves: {},
  expectedSales: {},
  referenceWholesale: { food: 1, consumer_goods: 1 },
  lastOrder: {},
  memory: {},
});

describe("retailTransitionPhase", () => {
  const cfg = { startTurn: 10, durationTurns: RETAIL_TRANSITION_DEFAULT_TURNS, legacyMarkup: 0.4 };

  it("stays fully legacy before startTurn and fully stocked at completion", () => {
    const before = retailTransitionPhase(cfg, 5);
    expect(before.stockShare).toBe(0);
    expect(before.legacyShare).toBe(1);
    expect(before.idleFixedCostShare).toBe(0);
    expect(before.active).toBe(false);

    const after = retailTransitionPhase(cfg, 10 + RETAIL_TRANSITION_DEFAULT_TURNS);
    expect(after.stockShare).toBe(1);
    expect(after.legacyShare).toBe(0);
    expect(after.idleFixedCostShare).toBe(1);
    expect(after.complete).toBe(true);
  });

  it("holds idle fixed costs at zero for the first quarter grace period, then ramps smoothly", () => {
    const graceEnd = 10 + Math.floor(RETAIL_TRANSITION_DEFAULT_TURNS * FIXED_COST_GRACE_SHARE);
    expect(retailTransitionPhase(cfg, 10).idleFixedCostShare).toBe(0);
    expect(retailTransitionPhase(cfg, graceEnd).idleFixedCostShare).toBe(0);
    const mid = retailTransitionPhase(cfg, 10 + 45);
    expect(mid.idleFixedCostShare).toBeGreaterThan(0.3);
    expect(mid.idleFixedCostShare).toBeLessThan(0.7);
    expect(mid.restockLeadShare).toBeGreaterThan(mid.stockShare);
  });
});

describe("split and legacy pass-through reconciliation", () => {
  const budgets = {
    a: { food: 1000, consumer_goods: 800, electronics: 400 },
    b: { food: 500, consumer_goods: 300, electronics: 100 },
  };
  const wholesale = { food: 1, consumer_goods: 1, electronics: 1 };

  it("conserves every dollar across legacy and stocked slices, even under market rationing", () => {
    const phase = retailTransitionPhase({ startTurn: 0, durationTurns: 72, legacyMarkup: 0.4 }, 24);
    const { legacyBudgets, stockedBudgets } = splitBudgetsForTransition(budgets, phase.stockShare);
    const stores = [store("big", 3000, "standard"), store("lean", 500, "brick_mortar")];
    const legacy = settleLegacyPassThroughSlice({
      stores,
      stateIds: ["a", "b"],
      legacyBudgets,
      wholesale,
      legacyMarkup: phase.legacyMarkup,
    });
    const floors = transitionRestockFloors({
      stores,
      stateIds: ["a", "b"],
      budgets,
      wholesale,
      restockLeadShare: phase.restockLeadShare,
    });
    const turn = runShelfTurn({
      stores,
      stateIds: ["a", "b"],
      budgets: stockedBudgets,
      wholesale,
      inputPrices: {},
      inputAvailability: {},
      params: DEFAULT_RETAIL_PARAMS,
      transition: {
        idleFixedCostShare: phase.idleFixedCostShare,
        legacyMarkupByStore: legacy.markupByStore,
        legacyUnitsByStore: legacy.unitsByStore,
        legacyUsedCapacityByStore: legacy.usedCapacityByStore,
        restockFloorByStore: floors,
      },
    });
    // Empty shelves still generate gentle pre-stocking orders from the restock floors.
    expect(turn.orders.length).toBeGreaterThan(0);

    const directFill = { "a|food": 0.8 };
    const settledMarkup: Record<string, number> = {};
    for (const ch of legacy.channels) {
      const f = ch.stateId === "a" && ch.good === "food" ? 0.8 : 1;
      for (const [id, m] of Object.entries(ch.markupByStore))
        settledMarkup[id] = (settledMarkup[id] ?? 0) + m * f;
    }
    const closed = receiveRestock(
      turn,
      turn.orders.map((o) => ({ storeId: o.storeId, good: o.good, units: o.units, unitCost: 1 })),
      settledMarkup
    );
    for (const l of closed.ledgers) {
      expect(stockValueReconciles(l)).toBe(true);
      expect(stockUnitsReconcile(l)).toBe(true);
    }

    const rows = householdChannelLedger({
      channels: turn.channels,
      storeUnits: {},
      directFill,
      wholesale,
      legacy: legacy.channels,
    });
    for (const row of rows) expect(channelRowReconciles(row)).toBe(true);
    const aFood = rows.find((r) => r.stateId === "a" && r.good === "food");
    expect(aFood?.budget).toBeCloseTo(1000);
    expect(aFood?.legacyStoreSpend).toBeGreaterThan(0);
    expect(aFood?.shortageKept).toBeGreaterThan(0);
  });

  it("shares a single input-adjusted physical unit throughput cap across legacy and stocked channels at any wholesale price", () => {
    const inputAvailability = { freight: 0.5 };
    for (const wholesalePrice of [0.5, 1, 2]) {
      const ws = {
        food: wholesalePrice,
        consumer_goods: wholesalePrice,
        electronics: wholesalePrice,
      };
      const stocked = {
        ...store("shop", 100, "brick_mortar"),
        range: ["food"] as StockedStore["range"],
        shelves: { food: { units: 300, averageCost: wholesalePrice } },
        expectedSales: { food: 100 },
        referenceWholesale: { food: wholesalePrice },
      };
      const rules = strategyRules(stocked.strategyId);
      const maxThroughput =
        stocked.capacityUnits *
        rules.throughputPerUnit *
        storeInputAvailability(rules, inputAvailability);

      const legacy = settleLegacyPassThroughSlice({
        stores: [stocked],
        stateIds: ["a"],
        legacyBudgets: { a: { food: 600, consumer_goods: 0, electronics: 0 } },
        wholesale: ws,
        legacyMarkup: 0.4,
        inputAvailability,
      });
      const turn = runShelfTurn({
        stores: [stocked],
        stateIds: ["a"],
        budgets: { a: { food: 600, consumer_goods: 0, electronics: 0 } },
        wholesale: ws,
        inputPrices: {},
        inputAvailability,
        params: DEFAULT_RETAIL_PARAMS,
        transition: {
          idleFixedCostShare: 0.5,
          legacyMarkupByStore: legacy.markupByStore,
          legacyUnitsByStore: legacy.unitsByStore,
          legacyUsedCapacityByStore: legacy.usedCapacityByStore,
        },
      });
      const legacyUnits = legacy.unitsByStore.shop ?? 0;
      const shelfUnits = turn.sales.reduce((n, s) => n + s.units, 0);
      expect(legacyUnits).toBeLessThanOrEqual(maxThroughput + 1e-6);
      expect(legacyUnits + shelfUnits).toBeLessThanOrEqual(maxThroughput + 1e-6);
      // When legacy saturates physical capacity, stocked shelves sell zero units on the same turn.
      expect(legacyUnits).toBeCloseTo(maxThroughput, 5);
      expect(shelfUnits).toBeCloseTo(0, 6);
    }
  });
});
