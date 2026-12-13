import { describe, expect, it } from "vitest";
import {
  allocateShelfSales,
  directPrice,
  goodwillAfter,
  tripAppeal,
  type ShelfOffer,
} from "./choice";

const offer = (storeId: string, stateId: string, price: number, appeal = 1): ShelfOffer => ({
  storeId,
  stateId,
  good: "food",
  price,
  appeal,
});

const allocate = (
  offers: ShelfOffer[],
  available: Record<string, number>,
  budgets: Record<string, number> = { a: 1000 }
) =>
  allocateShelfSales({
    good: "food",
    budgets,
    wholesale: 1,
    friction: 0.3,
    elasticity: 8,
    offers,
    available,
  });

describe("directPrice", () => {
  it("charges the friction as fewer units per unit of money", () => {
    expect(directPrice(1, 0.3)).toBeCloseTo(1 / 0.7);
  });
});

describe("goodwillAfter", () => {
  it("keeps full trust while the shelves are full", () => {
    expect(goodwillAfter(1, 1)).toBe(1);
  });

  it("drops on a stock-out and recovers a third of the gap a turn", () => {
    const path = [goodwillAfter(1, 0)];
    for (let i = 0; i < 3; i++) path.push(goodwillAfter(path[path.length - 1], 1));
    expect(path[0]).toBeCloseTo(0.4667, 3);
    expect(path[1]).toBeCloseTo(0.6444, 3);
    expect(path[3]).toBeGreaterThan(0.8);
    expect(path[3]).toBeLessThan(1);
  });
});

describe("tripAppeal", () => {
  const all = ["food", "consumer_goods", "electronics"] as const;
  const neutral = { food: 1.2, consumer_goods: 1.2, electronics: 1.2 };

  it("is neutral for a full-range store at the reference markup", () => {
    expect(
      tripAppeal({ stocked: all, priceOverWholesale: neutral, priceElasticity: 3 })
    ).toBeCloseTo(1);
  });

  it("rewards range and a cheap headline on often-bought goods", () => {
    const narrow = tripAppeal({
      stocked: ["electronics"],
      priceOverWholesale: neutral,
      priceElasticity: 3,
    });
    const leader = tripAppeal({
      stocked: all,
      priceOverWholesale: { ...neutral, food: 0.84 },
      priceElasticity: 3,
    });
    expect(narrow).toBeLessThan(0.5);
    expect(leader).toBeGreaterThan(1.5);
  });

  it("is zero for a store with nothing to sell", () => {
    expect(tripAppeal({ stocked: [], priceOverWholesale: {}, priceElasticity: 3 })).toBe(0);
  });
});

describe("allocateShelfSales", () => {
  it("sends the whole budget direct when there is no store", () => {
    const { sales, channels } = allocate([], {});
    expect(sales).toHaveLength(0);
    expect(channels[0]).toMatchObject({ budget: 1000, storeSpend: 0, directBudget: 1000 });
  });

  it("gives a store priced under buying direct most of the budget, and the rows add up", () => {
    const { sales, channels } = allocate([offer("s", "a", 1.2)], { s: 1e9 });
    expect(sales[0].revenue / 1000).toBeGreaterThan(0.75);
    expect(channels[0].storeSpend + channels[0].directBudget).toBeCloseTo(1000);
  });

  it("does not reward capacity that is not binding", () => {
    const small = allocate([offer("s", "a", 1.2), offer("t", "a", 1.2)], { s: 600, t: 600 });
    const big = allocate([offer("s", "a", 1.2), offer("t", "a", 1.2)], { s: 6000, t: 600 });
    expect(big.sales[0].revenue).toBeCloseTo(small.sales[0].revenue);
  });

  it("caps a store at its stock and passes the overflow to rivals and buying direct", () => {
    const { sales, channels } = allocate([offer("s", "a", 1.1), offer("t", "a", 1.2)], {
      s: 100,
      t: 1e9,
    });
    const s = sales.find((x) => x.storeId === "s");
    const t = sales.find((x) => x.storeId === "t");
    expect(s?.units).toBeCloseTo(100);
    expect(s?.wantedUnits).toBeGreaterThan(100);
    expect(t?.revenue).toBeGreaterThan(300);
    expect((s?.revenue ?? 0) + (t?.revenue ?? 0) + channels[0].directBudget).toBeCloseTo(1000);
  });

  it("loses households to buying direct when priced above it", () => {
    const { sales } = allocate([offer("s", "a", 1.8)], { s: 1e9 });
    expect(sales[0].revenue / 1000).toBeLessThan(0.3);
  });

  it("caps a store serving several states once, across all of them", () => {
    const { sales } = allocate(
      [offer("s", "a", 1.2), offer("s", "b", 1.2)],
      { s: 300 },
      {
        a: 1000,
        b: 1000,
      }
    );
    const total = sales.reduce((n, x) => n + x.units, 0);
    expect(total).toBeCloseTo(300);
    expect(sales[0].units).toBeCloseTo(sales[1].units);
  });
});
