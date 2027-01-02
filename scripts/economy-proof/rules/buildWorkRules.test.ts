import { describe, expect, it } from "vitest";
import { nextBuildingOrders } from "./buildWorkRules";
import type { BuildOrderRow } from "./pathRules";

const build = (over: Partial<BuildOrderRow> = {}): BuildOrderRow => ({
  id: "plant",
  size: 100,
  units: 50,
  startTurn: 10,
  onlineTurn: 20,
  delivered: null,
  base: 0,
  cost: 1000,
  country: "US",
  industry: "manufacturing",
  ...over,
});
const builder = JSON.stringify(["world", "investmentBuyer", "US", null, "USD"]);
const government = JSON.stringify(["world", "publicBuyer", "US", null, "USD"]);
const order = (accountId: string, commodity = "steel") => ({
  accountId,
  commodity,
  countryId: "US",
  units: 10,
  maximumSpend: 100,
});
const accounts = [
  { id: builder, cash: 100 },
  { id: government, cash: 100 },
];
const basket = () => ({ steel: 1 });

describe("building work from orders already placed", () => {
  it("stays level while the same orders are under way", () => {
    const next = nextBuildingOrders([order(builder)], accounts, [build()], 12, 12, basket);
    expect(next.orders[0].units).toBeCloseTo(10);
    expect(next.accounts[0].cash).toBeCloseTo(100);
  });

  it("drops by the share of an order that finishes, and only for building", () => {
    const builds = [build({ cost: 3000 }), build({ id: "other", onlineTurn: 30, cost: 2000 })];
    const next = nextBuildingOrders(
      [order(builder), order(government)],
      accounts,
      builds,
      20,
      20,
      basket
    );
    expect(next.orders.map((one) => one.units)).toEqual([expect.closeTo(2.5), 10]);
    expect(next.accounts.map((one) => one.cash)).toEqual([expect.closeTo(25), 100]);
  });

  it("leaves purchases alone when no order on file explains them", () => {
    const old = build({ cost: undefined });
    const next = nextBuildingOrders([order(builder)], accounts, [old], 20, 20, basket);
    expect(next.orders[0].units).toBe(10);
  });
});
