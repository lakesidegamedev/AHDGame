import { expect, it } from "vitest";
import { settleProducerMarket } from "@/lib/market/producerMarket/rules";
import { replayEqualPrices } from "./equalPriceReplay";

const groups = new Map([
  ["a", "large"],
  ["b", "large"],
  ["c", "small"],
  ["buyer", "other"],
]);
function market(split = false, state = "west", price = 2, units = 50) {
  const sellers = split
    ? ([
        ["a", 50],
        ["b", 40],
        ["c", 10],
      ] as const)
    : ([
        ["a", 90],
        ["c", 10],
      ] as const);
  const book = { book: "world", commodity: "steel", countryId: "US" };
  return settleProducerMarket({
    accounts: [...groups.keys()].map((id) => ({ id, cash: 1000 })),
    turn: 7,
    offers: sellers.map(([id, n]) => ({
      ...book,
      id,
      units: n,
      accountId: id,
      unitPrice: id === "c" ? price : 2,
      stateId: id === "c" ? state : "west",
    })),
    orders: [{ ...book, id: "purchase", units, accountId: "buyer", maximumUnitPrice: 4 }],
  }).tradeReceipt;
}
const stock = new Map([["c", 5]]);

it("gives a challenger a share only on tied paid orders, without changing price or total spending", () => {
  const normal = market();
  const result = replayEqualPrices(normal, groups, stock, 0.1);
  expect(result.tiedSpend).toBeCloseTo(100);
  expect(result.change.get("large")).toBeCloseTo(-4);
  expect(result.change.get("small")).toBeCloseTo(4);
  expect(result.shiftedSpend).toBeCloseTo(4);
  expect(replayEqualPrices(market(true), groups, stock, 0.1).change).toEqual(result.change);
  expect(replayEqualPrices(normal, groups, stock, 0).shiftedSpend).toBe(0);
});

it("respects same-region supply, prices, ownership, named contracts and full shelves", () => {
  expect(replayEqualPrices(market(false, "east"), groups, stock, 0.1).ties).toBe(0);
  expect(replayEqualPrices(market(false, "west", 1), groups, stock, 0.1).ties).toBe(0);
  expect(replayEqualPrices(market(), new Map(groups).set("buyer", "large"), stock, 0.1).ties).toBe(
    0
  );
  expect(replayEqualPrices(market(), groups, new Map(), 0.1).shiftedSpend).toBe(0);
  const receipt = market();
  const named = { ...receipt, orders: receipt.orders.map((o) => ({ ...o, contractUnitPrice: 2 })) };
  expect(replayEqualPrices(named, groups, stock, 0.1).ties).toBe(0);
});

it("does not promise the same unsold goods on two different orders", () => {
  const r = market(false, "west", 2, 25);
  const two = {
    ...r,
    orders: [...r.orders, { ...r.orders[0], id: "second" }],
    fills: [...r.fills, { ...r.fills[0], orderId: "second" }],
    tradeCount: 4,
  };
  const result = replayEqualPrices(two, groups, new Map([["c", 1.25]]), 0.1);
  expect(result.ties).toBe(2);
  expect(result.shiftedSpend).toBeCloseTo(2.5);
  expect(result.change.get("large")).toBeCloseTo(-2.5);
  expect(result.change.get("small")).toBeCloseTo(2.5);
});

it("can protect smaller groups even when they supply most of a particular order", () => {
  const trial = (a: number, b: number) =>
    replayEqualPrices(
      market(true),
      groups,
      stock,
      0.1,
      new Map([
        ["large", a],
        ["small", b],
      ])
    ).shiftedSpend;
  expect(trial(0.05, 0.0001)).toBeCloseTo(4);
  expect(trial(0.0001, 0.05)).toBe(0);
  expect(trial(0.0001, 0.0001)).toBe(0);
  expect(trial(0.08, 0.02)).toBe(0);
  expect(trial(0.05, 0.001)).toBeGreaterThan(0);
  expect(trial(0.05, 0.001)).toBeLessThan(4);
  expect(
    replayEqualPrices(market(), groups, stock, 0.1, new Map([["large", 0.05]])).shiftedSpend
  ).toBe(0);
});

it("measures 24 rounds of overbuilding while preserving a cheaper specialist's sales", () => {
  const shares = new Map([
    ["large", 0.08],
    ["small", 0.00005],
  ]);
  const series = [];
  for (let turn = 1; turn <= 24; turn++) {
    const settle = (price: number) =>
      settleProducerMarket({
        turn,
        accounts: [...groups.keys()].map((id) => ({ id, cash: 1000 })),
        offers: [
          { id: "a", accountId: "a", units: 80 + 10 * turn, unitPrice: 2 },
          { id: "c", accountId: "c", units: 10, unitPrice: price },
        ].map((o) => ({
          ...o,
          commodity: "steel",
          book: "world",
          countryId: "US",
          stateId: "west",
        })),
        orders: [
          {
            id: "order",
            accountId: "buyer",
            commodity: "steel",
            book: "world",
            units: 50,
            maximumUnitPrice: 2,
          },
        ],
      });
    const { tradeReceipt } = settle(2);
    const units = (50 * 10) / (90 + 10 * turn);
    const tied = replayEqualPrices(tradeReceipt, groups, new Map([["c", 10 - units]]), 0.1, shares);
    expect(tied.tiedSpend).toBeCloseTo(100);
    const gain = tied.change.get("small")!;
    expect(gain + tied.change.get("large")!).toBeCloseTo(0);
    const revised = units + gain / 2;
    expect(revised).toBeGreaterThan(units);
    expect(revised).toBeLessThanOrEqual(10);
    series.push(revised);
    const cheaper = settle(1.99).tradeReceipt;
    expect(cheaper.fills.find((f) => f.unitPrice === 1.99)?.units).toBeCloseTo(10);
    expect(replayEqualPrices(cheaper, groups, new Map(), 0.1, shares).shiftedSpend).toBe(0);
  }
  expect(series[0]).toBeCloseTo(7);
  expect(series[23]).toBeCloseTo(3.864, 3);
});
