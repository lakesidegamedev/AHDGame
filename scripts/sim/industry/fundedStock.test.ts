import { expect, it } from "vitest";
import { DEFAULT_RETAIL_PARAMS, type StockedStore } from "@/lib/stores/rules/stock/types";
import { closeStockBook, settleOwnedStock } from "./fundedStock";
import { stockUnitsReconcile, stockValueReconciles } from "@/lib/stores/rules/stock/stockLedger";

function shop(id: string): StockedStore {
  return {
    id,
    ownerId: "chain",
    homeStateId: "a",
    strategyId: "standard",
    capacityUnits: 500,
    range: ["food"],
    pricing: { basis: "average_cost", blanketMarkup: 0.2 },
    shelves: {},
    expectedSales: { food: 200 },
    referenceWholesale: { food: 1 },
    lastOrder: { food: 200 },
    memory: {},
  };
}
const input = {
  turn: 1,
  stores: [shop("1"), shop("2")],
  stateIds: ["a"],
  budgets: { a: { food: 0 } },
  wholesale: { food: 1, consumer_goods: 1, electronics: 1 },
  inputPrices: {},
  inputAvailability: {},
  params: DEFAULT_RETAIL_PARAMS,
  funds: new Map([["chain", { cash: 150, reserve: 100 }]]),
  suppliers: [
    {
      id: "farmer",
      ownerId: "farm",
      name: "Farm",
      good: "food" as const,
      outputUnits: 500,
      askPrice: 1,
      unitCost: 0.4,
      sellToRetailPool: true,
    },
  ],
  contracts: [],
};
it("spends one cash allowance across a chain, pays on delivery and writes off spoilage without charging again", () => {
  const a = settleOwnedStock(input);
  expect(a.householdSpend).toBe(0);
  expect(a.suppliers[0].revenue).toBeGreaterThan(0);
  expect(a.suppliers[0].revenue).toBeLessThanOrEqual(50);
  expect(a.stores[0].shelves.food!.units).toBeCloseTo(a.stores[1].shelves.food!.units, 12);
  expect(a.ownerCashChange.get("chain")).toBeCloseTo(-a.suppliers[0].revenue);
  const b = settleOwnedStock({
    ...input,
    stores: a.stores,
    suppliers: [],
    budgets: { a: { food: 5 } },
    policy: { defaultSalesTaxRate: 0.1 },
  });
  expect(b.householdSpend).toBeGreaterThan(0);
  expect(b.householdSpend).toBeLessThanOrEqual(5);
  expect(b.tax).toBeGreaterThan(0);
  expect(b.ownerCashChange.get("chain")! + b.tax).toBeCloseTo(b.householdSpend);
  expect(b.ledgers[0].spoilageWriteOff).toBeGreaterThan(0);
  for (const x of [...a.ledgers, ...b.ledgers]) {
    expect(stockUnitsReconcile(x)).toBe(true);
    expect(stockValueReconciles(x)).toBe(true);
  }
  expect(input.stores[0].shelves).toEqual({});
  expect(settleOwnedStock(input)).toEqual(a);
});
it("preserves direct purchases with no unreserved store cash", () => {
  const a = settleOwnedStock({
    ...input,
    budgets: { a: { food: 80 } },
    funds: new Map([["chain", { cash: 1, reserve: 5 }]]),
  });
  expect(a.householdSpend).toBeGreaterThan(0);
  expect(a.suppliers[0].revenue).toBeCloseTo(a.householdSpend);
  expect(a.fills).toHaveLength(0);
});
it("does not give a captive division a cash windfall or rebook household-funded sales", () => {
  const a = settleOwnedStock({
    ...input,
    suppliers: [{ ...input.suppliers[0], ownerId: "chain", outputUnits: 2.375 }],
  });
  expect(a.fills.reduce((n, f) => n + f.units, 0)).toBe(2.375);
  expect(a.ownerCashChange.get("chain")).toBe(0);
  expect(a.externalSupplierCash).toBe(0);
  expect(() => settleOwnedStock({ ...input, funds: new Map() })).toThrow();
});

it("reconciles supplier, direct, tax and store accounts for a day away including retries", () => {
  const c = {
    ...input,
    world: "one",
    country: "US",
    treasury: "tax",
    householdByState: new Map([["a", "buyer"]]),
    reserves: new Map([["chain", 100]]),
    budgets: { a: { food: 15 } },
    policy: { defaultSalesTaxRate: 0.08 },
    contracts: [
      {
        id: "deal",
        good: "food" as const,
        buyerOwnerId: "chain",
        supplierId: "farmer",
        volumeMode: "fixed_units" as const,
        volumeValue: 2.375,
        priceOffset: -0.1,
      },
    ],
  };
  const initial = {
    world: "one",
    country: "US",
    turn: 0,
    stores: input.stores,
    cash: new Map([
      ["buyer", 1000],
      ["chain", 500],
      ["farm", 0],
      ["tax", 0],
    ]),
  };
  let state = closeStockBook(initial, c);
  expect(
    state.last!.fills.filter((f) => f.channel === "contract").reduce((n, f) => n + f.units, 0)
  ).toBeCloseTo(2.375, 10);
  expect(state.last!.receipt.orders.every((o) => !o.storeRouted)).toBe(true);
  expect(state.last!.receipt.orders.some((o) => o.internalAccountingSiteId === "1")).toBe(true);
  expect(state.cash.get("farm")).toBeCloseTo(state.last!.suppliers[0].revenue, 8);
  for (let turn = 2; turn <= 24; turn++) {
    const args = { ...c, turn };
    state = closeStockBook(state, args);
    expect(closeStockBook(state, args)).toBe(state);
    expect([...state.cash.values()].reduce((n, v) => n + v, 0)).toBeCloseTo(1500, 8);
    expect(state.cash.get("chain")).toBeGreaterThanOrEqual(100 - 1e-7);
  }
  expect(state.cash.get("tax")).toBeGreaterThan(0);
  expect(closeStockBook(state, c)).toBe(state);
  expect(() => closeStockBook(initial, { ...c, world: "later" })).toThrow();
  expect(() => closeStockBook(initial, { ...c, turn: 2 })).toThrow();
  expect(() => closeStockBook(initial, { ...c, budgets: { a: { food: 1001 } } })).toThrow();
  expect(initial.cash.get("buyer")).toBe(1000);
});
