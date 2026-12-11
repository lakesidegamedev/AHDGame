import { describe, expect, it } from "vitest";
import { channelRowReconciles, householdChannelLedger } from "./channelLedger";
import { stockUnitsReconcile, stockValueReconciles } from "./stockLedger";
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
});
