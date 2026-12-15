import { DEMAND_CURVE_PRICE_SENSITIVITY } from "@/lib/market/producerMarket/demandCurveRules";
import { competitionPreferences, keepPricesForTrial } from "./rules/competitionTrial";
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

it("keeps price cuts attractive through 24 rounds of overbuilding with the seller curve", () => {
  const shares = new Map([
    ["large", 0.08],
    ["small", 0.00005],
  ]);
  const series = [];
  for (let turn = 1; turn <= 24; turn++) {
    const settle = (price: number, boost = 0) =>
      settleProducerMarket({
        turn,
        demandCurve: {
          priceSensitivity: DEMAND_CURVE_PRICE_SENSITIVITY,
          preferenceByAccount: competitionPreferences(groups, shares, {}, boost, "reduceLarge"),
        },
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
            fairShare: true,
            accountId: "buyer",
            commodity: "steel",
            book: "world",
            units: 50,
            maximumUnitPrice: 2,
          },
        ],
      });
    const base = settle(2);
    const units = base.offers.find((o) => o.id === "c")!.soldUnits;
    const tied = replayEqualPrices(
      base.tradeReceipt,
      groups,
      new Map([["c", 10 - units]]),
      0.1,
      shares
    );
    expect(tied.tiedSpend).toBeCloseTo(100);
    const gain = tied.change.get("small")!;
    expect(gain + tied.change.get("large")!).toBeCloseTo(0);
    const onlyAtTie = units + gain / 2;
    const cheaper = settle(1.99);
    const reduced = cheaper.offers.find((o) => o.id === "c")!.soldUnits;
    expect(
      replayEqualPrices(cheaper.tradeReceipt, groups, new Map(), 0.1, shares).shiftedSpend
    ).toBe(0);
    expect(reduced).toBeGreaterThan(units);
    expect(reduced).toBeLessThan(onlyAtTie);
    const matched = settle(2, 0.1);
    const lower = settle(1.99, 0.1);
    const preferred = matched.offers.find((o) => o.id === "c")!.soldUnits;
    const discounted = lower.offers.find((o) => o.id === "c")!.soldUnits;
    expect(preferred).toBeGreaterThan(units);
    expect(discounted).toBeGreaterThan(preferred);
    expect(discounted).toBeLessThanOrEqual(10);
    for (const result of [base, cheaper, matched, lower]) {
      expect(result.offers.reduce((sum, o) => sum + o.soldUnits, 0)).toBeCloseTo(50);
      expect(result.accounts.reduce((sum, a) => sum + a.cash, 0)).toBeCloseTo(4000);
      expect(result.offers.reduce((sum, o) => sum + o.revenue, 0)).toBeLessThanOrEqual(100.000001);
    }
    series.push(
      [units, onlyAtTie, reduced, preferred, discounted].map((x) => Number(x.toFixed(2)))
    );
  }
  expect(series[0]).toEqual([5, 7, 5.16, 5.45, 5.62]);
  expect(series[23]).toEqual([1.52, 3.86, 1.57, 1.66, 1.72]);
});

it("preserves existing preferences and does not reward a shell under a large owner", () => {
  const original = { a: 1.1, c: 0.9 };
  const shares = new Map([
    ["large", 0.08],
    ["small", 0.00005],
  ]);
  expect(competitionPreferences(groups, shares, original, 0, "raiseSmall")).toEqual(original);
  const result = competitionPreferences(groups, shares, original, 0.1, "raiseSmall");
  expect(result.a).toBe(1.1);
  expect(result.b).toBeUndefined();
  expect(result.c).toBeCloseTo(0.99);
  expect(result.buyer).toBeUndefined();
  const limited = competitionPreferences(groups, shares, original, 0.1, "reduceLarge");
  expect(limited.a).toBeCloseTo(1);
  expect(limited.b).toBeCloseTo(1 / 1.1);
  expect(limited.c).toBe(0.9);
  expect(original.c).toBe(0.9);
});

it("exposes lost sales when a weight splits a price and tests a shared cutoff", () => {
  const shares = new Map([
    ["large", 0.08],
    ["small", 0.00005],
  ]);
  const offers = [
    { id: "a", accountId: "a", units: 99999, unitPrice: 2 },
    { id: "c", accountId: "c", units: 1, unitPrice: 2 },
  ].map((offer) => ({ ...offer, book: "world", commodity: "steel", countryId: "US" }));
  const settle = (strength: number, price = 2) =>
    settleProducerMarket({
      turn: 1,
      accounts: [...groups.keys()].map((id) => ({ id, cash: id === "buyer" ? 100000 : 0 })),
      offers: [offers[0], { ...offers[1], unitPrice: price }],
      orders: [
        {
          id: "order",
          accountId: "buyer",
          book: "world",
          commodity: "steel",
          units: 50000,
          maximumUnitPrice: 2,
          fairShare: true,
        },
      ],
      demandCurve: {
        priceSensitivity: DEMAND_CURVE_PRICE_SENSITIVITY,
        preferenceByAccount: competitionPreferences(groups, shares, {}, strength, "reduceLarge"),
      },
    }).offers.find((o) => o.id === "c")!.soldUnits;
  expect(settle(0)).toBeCloseTo(0.5);
  expect(settle(0.1)).toBe(0);
  expect(settle(0, 1.99)).toBe(0);
  const small = 50000 / (99999 / 1.1 + 1);
  expect(small).toBeGreaterThan(0.5);
  const units = [50000 - small, small];
  const cutoff = 50000 * 0.0001;
  expect(keepPricesForTrial([0, 1], offers, units, cutoff, "samePrice")).toEqual([0, 1]);
  expect(
    keepPricesForTrial([0, 1], [offers[0], { unitPrice: 2.01 }], units, cutoff, "samePrice")
  ).toEqual([0]);
  expect(keepPricesForTrial([1], offers, units, cutoff, "samePrice")).toEqual([]);
  const lower = [offers[0], { unitPrice: 1.99 }];
  expect(keepPricesForTrial([0, 1], lower, units, cutoff, "samePrice")).toEqual([0]);
  expect(keepPricesForTrial([0, 1], lower, units, cutoff, "includeCheaper")).toEqual([0, 1]);
  expect(
    keepPricesForTrial([0, 1], [offers[0], { unitPrice: 2.01 }], units, cutoff, "includeCheaper")
  ).toEqual([0]);
  expect(keepPricesForTrial([1], lower, units, cutoff, "includeCheaper")).toEqual([]);
});
