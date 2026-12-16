import { collectBuyerTrades } from "./collectBuyerTrades";
import { describe, expect, it } from "vitest";
import {
  forEachProducerTradeFlow,
  producerTradeFlows,
  producerTrades,
  rustBinaryFillViews,
  rustBinaryReceiptOrderIndices,
  type ProducerOffer,
  type ProducerTradeReceipt,
  type PurchaseOrder,
} from "./producerQuotes";

const offer = (id: string, unitPrice: number, units: number, book = "world"): ProducerOffer => ({
  id,
  accountId: `seller-${id}`,
  commodity: "steel",
  book,
  units,
  unitPrice,
  countryId: "US",
});

const order: PurchaseOrder = {
  id: "buyer-order",
  accountId: "buyer",
  commodity: "steel",
  book: "world",
  units: 100,
  maximumUnitPrice: 50,
  countryId: "US",
};

const receipt = (offers: ProducerOffer[], supplierOfferIds: string[]): ProducerTradeReceipt => ({
  turn: 7,
  offers,
  orders: [order],
  fills: [{ orderId: order.id, kind: "sale", unitPrice: 10, units: 30, supplierOfferIds }],
  tradeCount: 1,
});

const withoutId = (trades: Iterable<{ id: string }>) =>
  [...trades].map(({ id: _id, ...rest }) => rest);

describe("named-supplier trade replay", () => {
  const offers = [
    offer("c", 10, 20),
    offer("a", 10, 40),
    offer("b", 12, 50),
    offer("d", 10, 30, "country:US"),
    offer("e", 10, 10),
  ];

  it("draws only on named offers at the fill's price and book, in book order", () => {
    // Listed out of order, with a repeat, an unknown id, a dearer offer and
    // one from another book: only a and c take part, in id order.
    const trades = [...producerTrades(receipt(offers, ["c", "zzz", "b", "d", "a", "c"]))];
    expect(trades.map((t) => t.offerId)).toEqual(["a", "c"]);
    expect(trades[0].units).toBeCloseTo((30 * 40) / 60, 12);
    expect(trades[1].units).toBeCloseTo((30 * 20) / 60, 12);
    expect(trades[0].id).toBe(JSON.stringify([7, order.id, "a"]));
  });

  it("yields the same trades without ids", () => {
    for (const ids of [
      ["c", "a"],
      ["e", "b", "a"],
    ]) {
      const r = receipt(offers, ids);
      expect([...producerTradeFlows(r)]).toEqual(withoutId(producerTrades(r)));
      const visited: Array<{ offerId: string; units: number; amount: number }> = [];
      forEachProducerTradeFlow(r, (_kind, o, _ord, units, _unitPrice, amount) => {
        visited.push({ offerId: o.id, units, amount });
      });
      expect(visited).toEqual(
        [...producerTradeFlows(r)].map((t) => ({
          offerId: t.offerId,
          units: t.units,
          amount: t.amount,
        }))
      );
    }
  });
});

describe("shared closing trade replay", () => {
  it("keeps eligible and fallback sellers separate across packed byte boundaries", () => {
    const offers = Array.from({ length: 18 }, (_, i) => offer(String(i).padStart(2, "0"), 10, 10));
    const data = receipt(
      offers,
      offers.map((o) => o.id)
    );
    const eligibleOfferIds = ["00", "07", "08", "16", "07", "absent"];
    const fallbackOfferIds = ["15", "08"];
    data.orders = [{ ...order, eligibleOfferIds, fallbackOfferIds }];
    const seen: string[] = [];
    const subscriber = {
      buyers: [order.accountId],
      visit: (_sale: boolean, idx: number) => seen.push(offers[idx].id),
    };
    collectBuyerTrades(data, subscriber, subscriber);
    expect(seen).toEqual(["00", "07", "08", "15", "16"]);
    seen.length = 0;
    const words = new Uint32Array(8).fill(0xffffffff);
    words[0] = 0;
    words[1] = 0;
    words[6] = 0;
    rustBinaryFillViews.set(data.fills, {
      fillsU32: words,
      fillsF64: Float64Array.of(10, 30, NaN),
      supSetTable: [offers.map((o) => o.id)],
      books: [],
      states: [],
      eligibility: {
        offerIds: offers.map((o) => o.id),
        indices: new Map([[eligibleOfferIds, 0]]),
        lists: [[0, 7, 8, 16, 7, 2 ** 32 + 3, 5.5]],
      },
    });
    collectBuyerTrades(data, subscriber);
    expect(seen).toEqual(["00", "07", "08", "15", "16"]);
  });

  it("resolves one contracted offer without admitting a different lane, price, owner or route", () => {
    const data: ProducerTradeReceipt = {
      turn: 8,
      tradeCount: 1,
      offers: [offer("mill", 10, 4), offer("other", 7, 4), offer("foreign", 7, 4, "country:GB")],
      orders: [],
      fills: [{ orderId: order.id, kind: "sale", units: 3, unitPrice: 7 }],
    };
    const contract = { ...order, supplierOfferId: "mill", contractUnitPrice: 7 };
    const trades = (buyer: PurchaseOrder) => {
      const current = { ...data, orders: [buyer] };
      const result: string[] = [];
      forEachProducerTradeFlow(current, (_kind, seller) => result.push(seller.id));
      return result;
    };
    expect(trades(contract)).toEqual(["mill"]);
    expect(trades({ ...contract, supplierOfferId: "foreign" })).toEqual([]);
    expect(trades({ ...contract, supplierOfferId: "missing" })).toEqual([]);
    expect(trades({ ...contract, contractUnitPrice: undefined })).toEqual([]);
    expect(trades({ ...contract, eligibleOfferIds: ["other"] })).toEqual([]);
    expect(trades({ ...contract, accountId: "seller-mill" })).toEqual([]);
  });

  it("distinguishes a missing country from a country with no sellers in the book", () => {
    const data: ProducerTradeReceipt = {
      turn: 8,
      tradeCount: 4,
      orders: [
        { ...order, id: "away", countryId: "GB" },
        { ...order, id: "unassigned", countryId: undefined },
        order,
        { ...order, id: "other", book: "country:GB" },
      ],
      offers: [
        offer("first", 10, 8),
        { ...offer("second", 10, 8), countryId: undefined },
        offer("third", 10, 8, "country:GB"),
      ],
      fills: ["away", "unassigned", order.id, "other"].map((orderId) => ({
        orderId,
        kind: "sale",
        units: 4,
        unitPrice: 10,
        homeCountry: true,
      })),
    };
    const seen: string[] = [];
    forEachProducerTradeFlow(data, (_kind, seller) => seen.push(seller.id));
    expect(seen).toEqual(["second", "first", "third"]);
  });

  it("updates pooled totals after named and home fills and leaves unrelated prices independent", () => {
    const data: ProducerTradeReceipt = {
      turn: 8,
      tradeCount: 7,
      orders: [order, { ...order, id: "other", book: "country:GB" }],
      offers: [
        offer("a", 10, 8),
        { ...offer("b", 10, 4), countryId: "GB" },
        offer("c", 12, 8),
        offer("d", 10, 8, "country:GB"),
      ],
      fills: [
        { orderId: order.id, kind: "sale", units: 2, unitPrice: 10, supplierOfferIds: ["a"] },
        { orderId: order.id, kind: "sale", units: 2, unitPrice: 10, homeCountry: true },
        { orderId: order.id, kind: "sale", units: 6, unitPrice: 12, supplierOfferIds: ["c"] },
        { orderId: order.id, kind: "sale", units: 4, unitPrice: 10 },
        { orderId: order.id, kind: "sale", units: 6, unitPrice: 12, homeCountry: true },
        { orderId: order.id, kind: "sale", units: 1, unitPrice: 10, supplierOfferIds: ["a"] },
        { orderId: order.id, kind: "sale", units: 4, unitPrice: 10, supplierOfferIds: ["a"] },
      ],
    };
    const replay = () => {
      const result: [string, number][] = [];
      forEachProducerTradeFlow(data, (_kind, seller, _buyer, units) =>
        result.push([seller.id, units])
      );
      return result;
    };
    const expected = replay();
    expect(expected).toEqual([
      ["a", 2],
      ["a", 2],
      ["c", 6],
      ["a", 2],
      ["b", 2],
      ["c", 2],
      ["a", 1],
      ["a", 1],
    ]);
    const words = new Uint32Array(56).fill(0xffffffff);
    for (let i = 0; i < 7; i++) {
      words[i * 8] = 1;
      words[i * 8 + 1] = i === 1 || i === 4 ? 2 : 0;
    }
    words[6] = 0;
    words[22] = 1;
    words[46] = 0;
    words[54] = 0;
    rustBinaryFillViews.set(data.fills, {
      fillsU32: words,
      fillsF64: Float64Array.of(
        10,
        2,
        NaN,
        10,
        2,
        NaN,
        12,
        6,
        NaN,
        10,
        4,
        NaN,
        12,
        6,
        NaN,
        10,
        1,
        NaN,
        10,
        4,
        NaN
      ),
      supSetTable: [["a"], ["c"]],
      books: [],
      states: [],
    });
    rustBinaryReceiptOrderIndices.set(data.fills, Uint32Array.of(1, 0));
    expect(replay()).toEqual(expected);
  });

  it("keeps country stock separate and filters reused supplier sets for each buyer", () => {
    const data: ProducerTradeReceipt = {
      turn: 8,
      tradeCount: 3,
      orders: [order, { ...order, id: "other", accountId: "other", countryId: "CA" }],
      offers: [offer("us", 10, 4), { ...offer("ca", 10, 6), countryId: "CA" }],
      fills: [],
    };
    const words = new Uint32Array(24).fill(0xffffffff);
    for (let i = 0; i < 3; i++) {
      words[i * 8] = i === 1 ? 1 : 0;
      words[i * 8 + 1] = 2;
      if (i > 0) words[i * 8 + 6] = 0;
    }
    rustBinaryFillViews.set(data.fills, {
      fillsU32: words,
      fillsF64: Float64Array.of(10, 2, NaN, 10, 6, NaN, 10, 4, NaN),
      supSetTable: [["us", "ca", "us"]],
      books: [],
      states: [],
    });
    const sales: [string, string, number][] = [];
    forEachProducerTradeFlow(data, (_kind, seller, buyer, units) => {
      sales.push([seller.id, buyer.accountId, units]);
    });
    expect(sales).toEqual([
      ["us", "buyer", 2],
      ["ca", "other", 6],
      ["us", "buyer", 2],
    ]);
  });

  it("preserves pooled stock across unrelated fills and remapped binary orders", () => {
    const data: ProducerTradeReceipt = {
      turn: 8,
      tradeCount: 3,
      orders: [
        order,
        { ...order, id: "other", accountId: "other" },
        { ...order, id: "investment", accountId: "fund" },
      ],
      offers: [offer("mill", 10, 100)],
      fills: [],
    };
    const words = new Uint32Array(24).fill(0xffffffff);
    for (let i = 0; i < 3; i++) {
      words[i * 8] = i;
      words[i * 8 + 1] = 0;
    }
    rustBinaryFillViews.set(data.fills, {
      fillsU32: words,
      fillsF64: Float64Array.of(10, 40, NaN, 10, 20, NaN, 10, 50, NaN),
      supSetTable: [],
      books: [],
      states: [],
    });
    rustBinaryReceiptOrderIndices.set(data.fills, Uint32Array.of(1, 2, 0));
    const actual: number[] = [];
    collectBuyerTrades(
      data,
      { buyers: ["fund"], visit: (_s, _o, _b, _units, _p, amount) => actual.push(amount) },
      { buyers: ["buyer"], visit: (_s, _o, _b, units) => actual.push(units) }
    );
    const expected: number[] = [];
    forEachProducerTradeFlow(data, (_kind, _offer, buyer, units, _price, amount) => {
      if (buyer.accountId === "fund") expected.push(amount);
      if (buyer.accountId === "buyer") expected.push(units);
    });
    expect(actual).toEqual(expected);
    expect(actual[0]).toBe(200);
    expect(actual[1]).toBeCloseTo(40, 12);
  });

  it("only prepares restrictions for filled orders and delivers each trade once per subscriber", () => {
    let unusedReads = 0;
    let passes = 0;
    const base = receipt([offer("mill", 10, 100)], ["mill"]);
    const data = {
      ...base,
      orders: [
        order,
        {
          ...order,
          id: "unused",
          get eligibleOfferIds() {
            unusedReads++;
            return ["mill"];
          },
        },
      ],
      get fills() {
        passes++;
        return base.fills;
      },
    };
    const amounts: number[] = [];
    const units: number[] = [];
    collectBuyerTrades(data, undefined);
    expect(passes).toBe(0);
    collectBuyerTrades(
      data,
      {
        buyers: ["buyer", "buyer"],
        visit: (_sale, _offer, _order, _units, _price, amount) => amounts.push(amount),
      },
      { buyers: ["buyer"], visit: (_sale, _offer, _order, delivered) => units.push(delivered) },
      {
        buyers: ["unrelated"],
        visit: () => {
          throw Error("wrong buyer");
        },
      }
    );
    expect(passes).toBe(1);
    expect(amounts).toEqual([300]);
    expect(units).toEqual([30]);
    expect(unusedReads).toBe(0);
  });
});

describe("internal transfer replay", () => {
  const transfer = (orderId: string, units: number) => ({
    orderId,
    kind: "internalTransfer" as const,
    units,
    unitPrice: 0,
  });

  it("keeps price and id order across books, retries and later withdrawals", () => {
    const own = (id: string, price: number, book = "world") => ({
      ...offer(id, price, 8, book),
      accountId: order.accountId,
    });
    const data: ProducerTradeReceipt = {
      turn: 8,
      tradeCount: 9,
      offers: [
        own("c", 2),
        offer("other", 2, 8),
        own("a", 3),
        own("b", 2),
        own("local", 2, "local"),
        ...Array.from({ length: 32 }, (_, i) => offer("world-" + i, 2, 8)),
        ...Array.from({ length: 32 }, (_, i) => offer("local-" + i, 2, 8, "local")),
      ],
      orders: [
        order,
        { ...order, id: "local", book: "local" },
        { ...order, id: "other", accountId: "seller-other" },
        { ...order, id: "outside", accountId: "outside" },
      ],
      fills: [
        transfer(order.id, 6),
        transfer("local", 2),
        transfer("other", 3),
        transfer(order.id, 18),
        {
          orderId: "outside",
          kind: "sale",
          units: 7,
          unitPrice: 2,
          supplierOfferIds: ["b", "other"],
        },
      ],
    };
    const before = structuredClone(data);
    const buyers = data.orders.map((o) => o.accountId);
    expect(() =>
      collectBuyerTrades(data, {
        buyers,
        visit: () => {
          throw Error("interrupt");
        },
      })
    ).toThrow("interrupt");
    for (let attempt = 0; attempt < 2; attempt++) {
      const actual: [string, number][] = [];
      collectBuyerTrades(data, {
        buyers,
        visit: (_sale, idx, _order, units) => actual.push([data.offers[idx].id, units]),
      });
      expect(actual).toEqual([
        ["b", 2],
        ["c", 2],
        ["a", 2],
        ["local", 2],
        ["other", 3],
        ["b", 6],
        ["c", 6],
        ["a", 6],
        ["other", 5],
      ]);
    }
    expect(data).toEqual(before);
  });

  it.each([0, 1, 31, 32, 33])("handles empty or distinct owners at width %i", (width) => {
    const data: ProducerTradeReceipt = {
      turn: 8,
      tradeCount: width ? 1 : 0,
      offers: Array.from({ length: width }, (_, i) => offer(String(i), 2, 8)),
      orders: [order, { ...order, id: "first", accountId: "seller-0" }],
      fills: [transfer(order.id, 1), transfer("first", 1)],
    };
    const actual: number[] = [];
    collectBuyerTrades(data, {
      buyers: ["buyer", "seller-0"],
      visit: (_sale, idx) => actual.push(idx),
    });
    expect(actual).toEqual(width ? [0] : []);
  });
});

it("keeps local price buckets separate and consumes stock for unobserved buyers", () => {
  const data: ProducerTradeReceipt = {
    turn: 8,
    tradeCount: 3,
    offers: [
      { ...offer("local", 10, 8), stateId: "CA" },
      { ...offer("other", 10, 8), stateId: "TX" },
      ...Array.from({ length: 32 }, (_, i) => ({
        ...offer("away" + i, 10, 8),
        countryId: "GB",
        stateId: "LON",
      })),
    ],
    orders: [{ ...order, id: "prior", accountId: "prior" }, order],
    fills: [
      { orderId: "prior", kind: "sale", units: 4, unitPrice: 10, sellerState: "CA" },
      { orderId: order.id, kind: "sale", units: 6, unitPrice: 10, homeCountry: true },
      { orderId: order.id, kind: "sale", units: 6, unitPrice: 10, sellerState: "CA" },
    ],
  };
  const actual: number[][] = [];
  collectBuyerTrades(data, {
    buyers: ["buyer"],
    visit: (_sale, idx, _order, units) => actual.push([idx, units]),
  });
  expect(actual).toEqual([
    [0, 2],
    [1, 4],
    [0, 2],
  ]);
});
