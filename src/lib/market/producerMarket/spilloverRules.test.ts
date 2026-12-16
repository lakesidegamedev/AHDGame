import { describe, expect, it } from "vitest";
import { spilloverOrders } from "./spilloverRules";
import type { PurchaseOrder } from "./rules";

const order = (id: string, commodity: string, units: number, price: number): PurchaseOrder => ({
  id,
  accountId: "hh",
  commodity,
  book: "world",
  units,
  maximumUnitPrice: price,
});
const laneKey = (c: string, b: string) => `${c}|${b}`;

describe("same-turn spillover", () => {
  const orders = [
    order("care", "healthcare_services", 10, 10),
    order("tv", "electronics", 5, 20),
    order("food", "food", 20, 5),
  ];
  // Healthcare sold out and filled 40 of 100 wanted; electronics and food have stock.
  const outcomes = new Map([
    ["care", { cost: 40, deliveredUnits: 4 }],
    ["tv", { cost: 100, deliveredUnits: 5 }],
    ["food", { cost: 100, deliveredUnits: 20 }],
  ]);
  const unsold = new Map([
    [laneKey("electronics", "world"), 3],
    [laneKey("food", "world"), 50],
  ]);

  it("a sold-out lane that delivered every unit below the ceiling strands nothing", () => {
    const { stats } = spilloverOrders({
      orders,
      accounts: new Set(["hh"]),
      outcomes: new Map([
        ["care", { cost: 50, deliveredUnits: 10 }],
        ["tv", { cost: 100, deliveredUnits: 5 }],
        ["food", { cost: 100, deliveredUnits: 20 }],
      ]),
      unsoldUnits: new Map(),
      laneKey,
      share: 0.7,
    });
    expect(stats.strandedSpend).toBe(0);
  });

  it("moves the substitution share of stranded spend onto lanes with supply, by what was wanted there", () => {
    const { orders: next, stats } = spilloverOrders({
      orders,
      accounts: new Set(["hh"]),
      outcomes,
      unsoldUnits: unsold,
      laneKey,
      share: 0.7,
    });
    expect(stats.strandedSpend).toBeCloseTo(60, 10);
    expect(stats.extraRequested).toBeCloseTo(42, 10);
    const spendOf = (id: string) => {
      const o = next.find((x) => x.id === id)!;
      return Math.min(o.units * o.maximumUnitPrice, o.maximumSpend ?? Infinity);
    };
    expect(spendOf("care")).toBeCloseTo(100, 10);
    expect(spendOf("tv")).toBeCloseTo(100 + 42 * 0.5, 10);
    expect(spendOf("food")).toBeCloseTo(100 + 42 * 0.5, 10);
  });

  it("names the units each order gained, so measures can leave them out", () => {
    const { extraUnits } = spilloverOrders({
      orders,
      accounts: new Set(["hh"]),
      outcomes,
      unsoldUnits: unsold,
      laneKey,
      share: 0.7,
    });
    expect([...extraUnits.keys()].sort()).toEqual(["food", "tv"]);
    expect(extraUnits.get("tv")).toBeCloseTo(21 / 20, 10);
    expect(extraUnits.get("food")).toBeCloseTo(21 / 5, 10);
  });

  it("changes nothing when nothing is stranded, for other buyers, or at zero share", () => {
    const allSupply = new Map([
      [laneKey("healthcare_services", "world"), 5],
      [laneKey("electronics", "world"), 3],
      [laneKey("food", "world"), 50],
    ]);
    expect(
      spilloverOrders({
        orders,
        accounts: new Set(["hh"]),
        outcomes,
        unsoldUnits: allSupply,
        laneKey,
        share: 0.7,
      }).orders
    ).toEqual(orders);
    expect(
      spilloverOrders({
        orders,
        accounts: new Set(["x"]),
        outcomes,
        unsoldUnits: unsold,
        laneKey,
        share: 0.7,
      }).orders
    ).toEqual(orders);
    expect(
      spilloverOrders({
        orders,
        accounts: new Set(["hh"]),
        outcomes,
        unsoldUnits: unsold,
        laneKey,
        share: 0,
      }).stats.extraRequested
    ).toBe(0);
  });

  it("does not push stranded spend anywhere when every lane is sold out", () => {
    const none = spilloverOrders({
      orders,
      accounts: new Set(["hh"]),
      outcomes,
      unsoldUnits: new Map(),
      laneKey,
      share: 0.7,
    });
    expect(none.stats.extraRequested).toBe(0);
    expect(none.orders).toEqual(orders);
  });

  it("ignores lower demand-curve steps and raises spendGroup alongside spilled top steps", () => {
    const careGroup = { id: "hh:care", maximumSpend: 100 };
    const foodGroup = { id: "hh:food", maximumSpend: 100 };
    const ladderOrders: PurchaseOrder[] = [
      {
        ...order("care:0", "healthcare_services", 10, 10),
        maximumSpend: 100,
        spendGroup: careGroup,
      },
      {
        ...order("care:1", "healthcare_services", 2, 8.5),
        maximumSpend: 17,
        demandStep: 1,
        spendGroup: careGroup,
      },
      { ...order("food:0", "food", 20, 5), maximumSpend: 100, spendGroup: foodGroup },
      {
        ...order("food:1", "food", 3, 4.25),
        maximumSpend: 12.75,
        demandStep: 1,
        spendGroup: foodGroup,
      },
    ];
    // Step 0 of healthcare delivered 100%; unfilled bargain step 1 must strand nothing.
    const fullTop = spilloverOrders({
      orders: ladderOrders,
      accounts: new Set(["hh"]),
      outcomes: new Map([
        ["care:0", { cost: 95, deliveredUnits: 10 }],
        ["care:1", { cost: 0, deliveredUnits: 0 }],
        ["food:0", { cost: 90, deliveredUnits: 20 }],
        ["food:1", { cost: 0, deliveredUnits: 0 }],
      ]),
      unsoldUnits: new Map([[laneKey("food", "world"), 50]]),
      laneKey,
      share: 0.7,
    });
    expect(fullTop.stats.strandedSpend).toBe(0);
    expect(fullTop.stats.extraRequested).toBe(0);

    // Partial top-step fill spills only top-step shortfall and raises food's spendGroup on all steps.
    const shortTop = spilloverOrders({
      orders: ladderOrders,
      accounts: new Set(["hh"]),
      outcomes: new Map([
        ["care:0", { cost: 40, deliveredUnits: 4 }],
        ["care:1", { cost: 0, deliveredUnits: 0 }],
        ["food:0", { cost: 90, deliveredUnits: 20 }],
        ["food:1", { cost: 0, deliveredUnits: 0 }],
      ]),
      unsoldUnits: new Map([[laneKey("food", "world"), 50]]),
      laneKey,
      share: 0.7,
    });
    expect(shortTop.stats.strandedSpend).toBeCloseTo(60, 10);
    expect(shortTop.stats.extraRequested).toBeCloseTo(42, 10);
    const food0 = shortTop.orders.find((o) => o.id === "food:0")!;
    const food1 = shortTop.orders.find((o) => o.id === "food:1")!;
    expect(food0.maximumSpend).toBeCloseTo(142, 10);
    expect(food0.spendGroup!.maximumSpend).toBeCloseTo(142, 10);
    expect(food1.spendGroup!.maximumSpend).toBeCloseTo(142, 10);
    expect(food1.units).toBe(3);
    expect(foodGroup.maximumSpend).toBe(100);
  });

  it("caps per-lane spillover to unsold units across households and redirects overflow to other open lanes", () => {
    const multiOrders: PurchaseOrder[] = [
      { ...order("a:care", "healthcare_services", 20, 10), accountId: "hh-a" },
      { ...order("a:food", "food", 20, 5), accountId: "hh-a" },
      { ...order("a:tv", "electronics", 5, 20), accountId: "hh-a" },
      { ...order("b:care", "healthcare_services", 20, 10), accountId: "hh-b" },
      { ...order("b:food", "food", 20, 5), accountId: "hh-b" },
      { ...order("b:tv", "electronics", 5, 20), accountId: "hh-b" },
    ];
    // Each household strands 200 (pool 140); food has only 4 unsold units (20 value), tv has 50.
    const next = spilloverOrders({
      orders: multiOrders,
      accounts: new Set(["hh-a", "hh-b"]),
      outcomes: new Map(),
      unsoldUnits: new Map([
        [laneKey("food", "world"), 4],
        [laneKey("electronics", "world"), 50],
      ]),
      laneKey,
      share: 0.7,
    });
    const foodExtra = (next.extraUnits.get("a:food") ?? 0) + (next.extraUnits.get("b:food") ?? 0);
    const tvExtra = (next.extraUnits.get("a:tv") ?? 0) + (next.extraUnits.get("b:tv") ?? 0);
    expect(foodExtra).toBeCloseTo(4, 9);
    expect(next.extraUnits.get("a:food")).toBeCloseTo(2, 9);
    expect(next.extraUnits.get("b:food")).toBeCloseTo(2, 9);
    // Remaining 280 - 20 = 260 spills cleanly onto electronics (13 units total).
    expect(tvExtra).toBeCloseTo(260 / 20, 9);
    expect(next.stats.extraRequested).toBeCloseTo(280, 9);
  });

  it("preserves base units when bid ceiling exceeds the anchor price", () => {
    // Mirrors withHouseholdBidCeiling: base units anchored at 10 (budget 100 -> 10 units),
    // but maximumUnitPrice raised 3x to 30 while maximumSpend stays 100.
    const next = spilloverOrders({
      orders: [
        order("care", "healthcare_services", 10, 10),
        {
          id: "fin",
          accountId: "hh",
          commodity: "financial_services",
          book: "world",
          units: 10,
          maximumUnitPrice: 30,
          maximumSpend: 100,
        },
      ],
      accounts: new Set(["hh"]),
      outcomes: new Map(),
      unsoldUnits: new Map([[laneKey("financial_services", "world"), 50]]),
      laneKey,
      share: 0.7,
    });
    const fin = next.orders.find((o) => o.id === "fin")!;
    const added = 70 / 30;
    expect(fin.maximumSpend).toBeCloseTo(170, 10);
    expect(fin.units).toBeCloseTo(10 + added, 10);
    expect(next.extraUnits.get("fin")).toBeCloseTo(added, 10);
    // Subtracting spillover extraUnits recovers the original first-choice demand (10).
    expect(fin.units - (next.extraUnits.get("fin") ?? 0)).toBeCloseTo(10, 10);
  });
});
