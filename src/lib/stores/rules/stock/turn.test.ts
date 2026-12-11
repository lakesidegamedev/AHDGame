import { describe, expect, it } from "vitest";
import { channelRowReconciles, householdChannelLedger } from "./channelLedger";
import { stockUnitsReconcile, stockValueReconciles } from "./stockLedger";
import { strategyRules } from "./strategies";
import { settleLegacyPassThroughSlice } from "./transition";
import { receiveRestock, runShelfTurn, type RetailTurnInput } from "./turn";
import { DEFAULT_RETAIL_PARAMS, type StockedStore } from "./types";

function store(
  patch: Partial<StockedStore> & Pick<StockedStore, "id" | "strategyId">
): StockedStore {
  return {
    ownerId: `owner-${patch.id}`,
    homeStateId: "a",
    capacityUnits: 500,
    range: ["food", "consumer_goods"],
    pricing: { basis: "average_cost", blanketMarkup: 0.2 },
    shelves: {
      food: { units: 600, averageCost: 1 },
      consumer_goods: { units: 600, averageCost: 1 },
    },
    expectedSales: { food: 200, consumer_goods: 200 },
    referenceWholesale: { food: 1, consumer_goods: 1 },
    lastOrder: { food: 200, consumer_goods: 200 },
    memory: {},
    ...patch,
  };
}

const input = (stores: StockedStore[], patch: Partial<RetailTurnInput> = {}): RetailTurnInput => ({
  stores,
  stateIds: ["a", "b"],
  budgets: {
    a: { food: 400, consumer_goods: 300, electronics: 100 },
    b: { food: 200, consumer_goods: 150, electronics: 50 },
  },
  wholesale: { food: 1, consumer_goods: 1, electronics: 1 },
  inputPrices: {},
  inputAvailability: {},
  params: DEFAULT_RETAIL_PARAMS,
  ...patch,
});

const unitsBought = (result: ReturnType<typeof runShelfTurn>, stateId: string) =>
  result.sales.filter((s) => s.stateId === stateId).reduce((n, s) => n + s.units, 0) +
  result.channels.filter((c) => c.stateId === stateId).reduce((n, c) => n + c.directSpendWanted, 0);

describe("runShelfTurn", () => {
  const local = store({ id: "local", strategyId: "brick_mortar" });
  const online = store({ id: "online", strategyId: "ecommerce", range: ["consumer_goods"] });

  it("offers local formats only at home and e-commerce everywhere in the country", () => {
    const result = runShelfTurn(input([local, online]));
    const states = (id: string) =>
      new Set(result.sales.filter((s) => s.storeId === id).map((s) => s.stateId));
    expect([...states("local")]).toEqual(["a"]);
    expect([...states("online")].sort()).toEqual(["a", "b"]);
  });

  it("leaves households better off with a store priced under buying direct", () => {
    const without = runShelfTurn(input([]));
    const withStore = runShelfTurn(input([local]));
    expect(unitsBought(withStore, "a")).toBeGreaterThan(unitsBought(without, "a"));
  });

  it("keeps every row adding up once the market delivers", () => {
    const turn = runShelfTurn(input([local, online]));
    const closed = receiveRestock(
      turn,
      turn.orders.map((o) => ({ storeId: o.storeId, good: o.good, units: o.units, unitCost: 1 }))
    );
    for (const l of closed.ledgers) {
      expect(stockValueReconciles(l)).toBe(true);
      expect(stockUnitsReconcile(l)).toBe(true);
    }
    const rows = householdChannelLedger({
      channels: turn.channels,
      storeUnits: {},
      directFill: { "a|food": 0.5 },
      wholesale: { food: 1, consumer_goods: 1, electronics: 1 },
    });
    for (const row of rows) expect(channelRowReconciles(row)).toBe(true);
    expect(rows.find((r) => r.stateId === "a" && r.good === "food")?.shortageKept).toBeGreaterThan(
      0
    );
  });

  it("lets a binding input shortage cut what e-commerce can sell", () => {
    const normal = runShelfTurn(input([online]));
    const crunch = runShelfTurn(input([online], { inputAvailability: { network_services: 0.1 } }));
    const sold = (r: typeof normal) => r.sales.reduce((n, s) => n + s.units, 0);
    expect(sold(crunch)).toBeLessThan(sold(normal) * 0.5);
  });

  it("loses trust for empty shelves but not for a full store turning shoppers away", () => {
    const empty = store({
      id: "empty",
      strategyId: "brick_mortar",
      shelves: {
        food: { units: 5, averageCost: 1 },
        consumer_goods: { units: 600, averageCost: 1 },
      },
    });
    const tiny = store({ id: "tiny", strategyId: "brick_mortar", capacityUnits: 20 });
    const a = runShelfTurn(input([empty])).stores[0].memory.a.goodwill;
    const b = runShelfTurn(input([tiny])).stores[0].memory.a.goodwill;
    expect(a.food).toBeLessThan(0.9);
    expect(b.food).toBe(1);
  });

  it("charges fixed costs on idle capacity", () => {
    const busy = runShelfTurn(input([local])).ledgers[0];
    const idle = runShelfTurn(input([{ ...local, capacityUnits: 5000 }])).ledgers[0];
    expect(idle.fixedRunningCost).toBeGreaterThan(busy.fixedRunningCost * 5);
  });

  it("recomputes variable costs and delivered freight against settled legacy units", () => {
    const emptyShop = store({
      id: "empty",
      strategyId: "brick_mortar",
      shelves: {},
      expectedSales: {},
      lastOrder: {},
    });
    const wholesale = { food: 1, consumer_goods: 1, electronics: 1 };
    const legacy = settleLegacyPassThroughSlice({
      stores: [emptyShop],
      stateIds: ["a"],
      legacyBudgets: { a: { food: 300, consumer_goods: 200, electronics: 0 } },
      wholesale,
      legacyMarkup: 0.4,
    });
    const turn = runShelfTurn(
      input([emptyShop], {
        stateIds: ["a"],
        budgets: { a: { food: 0, consumer_goods: 0, electronics: 0 } },
        transition: {
          idleFixedCostShare: 0,
          legacyMarkupByStore: legacy.markupByStore,
          legacyUnitsByStore: legacy.unitsByStore,
          legacyUsedCapacityByStore: legacy.usedCapacityByStore,
        },
      })
    );
    expect(turn.freightDemand[0].totalUnits).toBeGreaterThan(0);

    // Zero fill: no delivered units means zero delivered freight, zero variable cost, zero loss.
    const zeroFill = receiveRestock(turn, [], {
      markupByStore: { empty: 0 },
      unitsByStore: { empty: 0 },
      inputPrices: {},
      idleFixedCostShare: 0,
    });
    expect(zeroFill.freightDemand[0].totalUnits).toBe(0);
    expect(zeroFill.ledgers[0].variableRunningCost).toBe(0);
    expect(zeroFill.ledgers[0].legacyMarkupEarned).toBe(0);
    expect(zeroFill.ledgers[0].profit).toBe(0);

    // Half fill scales variable costs and delivered freight to settled units.
    const halfUnits = (legacy.unitsByStore.empty ?? 0) * 0.5;
    const halfFill = receiveRestock(turn, [], {
      markupByStore: { empty: (legacy.markupByStore.empty ?? 0) * 0.5 },
      unitsByStore: { empty: halfUnits },
      inputPrices: {},
      idleFixedCostShare: 0,
    });
    expect(halfFill.freightDemand[0].totalUnits).toBeCloseTo(
      turn.freightDemand[0].totalUnits * 0.5,
      6
    );
    expect(halfFill.ledgers[0].variableRunningCost).toBeCloseTo(
      turn.ledgers[0].variableRunningCost * 0.5,
      6
    );
  });

  it("keeps aging discontinued stock and caps new restock orders to remaining physical shelf space", () => {
    const cap = 100;
    const rules = strategyRules("brick_mortar");
    const shelfSpace = cap * rules.throughputPerUnit * rules.shelfTurns; // 300 units
    let shop = store({
      id: "switcher",
      strategyId: "brick_mortar",
      capacityUnits: cap,
      range: ["electronics"],
      shelves: { food: { units: shelfSpace, averageCost: 1 } },
      expectedSales: { electronics: 100 },
      referenceWholesale: { electronics: 1 },
      lastOrder: { electronics: 0 },
    });
    for (let t = 0; t < 4; t++) {
      const turn = runShelfTurn(
        input([shop], {
          stateIds: ["a"],
          budgets: { a: { food: 400, consumer_goods: 0, electronics: 400 } },
        })
      );
      const ledger = turn.ledgers[0];
      expect(ledger.unitsSpoiled.food ?? 0).toBeGreaterThan(0);
      expect(ledger.spoilageWriteOff).toBeGreaterThan(0);
      const next = turn.stores[0];
      const totalHeldAfterSpoil =
        (next.shelves.food?.units ?? 0) + (next.shelves.electronics?.units ?? 0);
      const totalOrdered = turn.orders.reduce((n, o) => n + o.units, 0);
      expect(totalHeldAfterSpoil + totalOrdered).toBeLessThanOrEqual(shelfSpace + 1e-6);
      const closed = receiveRestock(
        turn,
        turn.orders.map((o) => ({ storeId: o.storeId, good: o.good, units: o.units, unitCost: 1 }))
      );
      shop = closed.stores[0];
    }

    // Downsizing capacity stops new orders while held units exceed the smaller physical shelf space.
    const downsized = store({
      id: "small",
      strategyId: "brick_mortar",
      capacityUnits: 40,
      range: ["food"],
      shelves: { food: { units: 250, averageCost: 1 } },
      expectedSales: { food: 100 },
      lastOrder: { food: 100 },
    });
    const downTurn = runShelfTurn(
      input([downsized], {
        stateIds: ["a"],
        budgets: { a: { food: 20, consumer_goods: 0, electronics: 0 } },
      })
    );
    expect(downTurn.orders).toHaveLength(0);
  });

  it("prevents out-of-stock promotions from drawing phantom traffic while still allowing empty stores to recover", () => {
    let promoShop = store({
      id: "promo",
      strategyId: "brick_mortar",
      shelves: {
        food: { units: 0, averageCost: 1 },
        consumer_goods: { units: 600, averageCost: 1 },
      },
      pricing: {
        basis: "average_cost",
        blanketMarkup: 0.2,
        lossLeader: { good: "food", markup: -0.5, featuredShare: 0.25 },
      },
    });
    let plainShop = store({
      id: "plain",
      strategyId: "brick_mortar",
      shelves: {
        food: { units: 0, averageCost: 1 },
        consumer_goods: { units: 600, averageCost: 1 },
      },
      pricing: { basis: "average_cost", blanketMarkup: 0.2 },
    });

    for (let t = 0; t < 2; t++) {
      const turn = runShelfTurn(
        input([promoShop, plainShop], {
          stateIds: ["a"],
          budgets: { a: { food: 400, consumer_goods: 400, electronics: 0 } },
        })
      );
      const promoCg = turn.sales
        .filter((s) => s.storeId === "promo" && s.good === "consumer_goods")
        .reduce((n, s) => n + s.units, 0);
      const plainCg = turn.sales
        .filter((s) => s.storeId === "plain" && s.good === "consumer_goods")
        .reduce((n, s) => n + s.units, 0);
      expect(promoCg).toBeCloseTo(plainCg, 9);

      // Both stores still place identical non-promotional food restock orders to recover.
      const promoFoodOrder =
        turn.orders.find((o) => o.storeId === "promo" && o.good === "food")?.units ?? 0;
      const plainFoodOrder =
        turn.orders.find((o) => o.storeId === "plain" && o.good === "food")?.units ?? 0;
      expect(promoFoodOrder).toBeGreaterThan(0);
      expect(promoFoodOrder).toBeCloseTo(plainFoodOrder, 9);

      // Advance without delivering food so turn 2 verifies memory carries no phantom promo boost either.
      const closed = receiveRestock(
        turn,
        turn.orders
          .filter((o) => o.good !== "food")
          .map((o) => ({ storeId: o.storeId, good: o.good, units: o.units, unitCost: 1 }))
      );
      promoShop = closed.stores.find((s) => s.id === "promo")!;
      plainShop = closed.stores.find((s) => s.id === "plain")!;
    }
  });
});
