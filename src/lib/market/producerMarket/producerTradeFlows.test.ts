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
