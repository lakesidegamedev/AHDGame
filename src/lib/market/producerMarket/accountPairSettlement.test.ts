import { describe, expect, it } from "vitest";
import { producerTrades, settleProducerMarket } from "./rules";

const blockedAccountPairs = new Map([["seller-a", new Set(["buyer"])]]);
const base = {
  turn: 1,
  accounts: [
    { id: "buyer", cash: 100 },
    { id: "seller-a", cash: 0 },
    { id: "seller-b", cash: 0 },
  ],
  offers: [
    { id: "a", accountId: "seller-a", commodity: "iron", book: "world", units: 10, unitPrice: 1 },
    { id: "b", accountId: "seller-b", commodity: "iron", book: "world", units: 10, unitPrice: 1 },
  ],
  blockedAccountPairs,
};

describe("counterparty restrictions in producer settlement", () => {
  for (const fairShare of [false, true]) {
    it(`excludes the blocked seller and replays the same trade (fairShare=${fairShare})`, () => {
      const result = settleProducerMarket({
        ...base,
        orders: [
          {
            id: "order",
            accountId: "buyer",
            commodity: "iron",
            book: "world",
            units: 10,
            maximumUnitPrice: 1,
            fairShare,
          },
        ],
      });
      expect(result.offers.find((offer) => offer.id === "a")?.soldUnits).toBe(0);
      expect(result.offers.find((offer) => offer.id === "b")?.soldUnits).toBe(10);
      expect([...producerTrades(result.tradeReceipt)].map((trade) => trade.offerId)).toEqual(["b"]);
    });
  }
  it("keeps fair-share allocation unchanged when the named pair is not on the book", () => {
    const orders = [
      {
        id: "one",
        accountId: "buyer",
        commodity: "iron",
        book: "world",
        units: 10,
        maximumUnitPrice: 1,
        fairShare: true,
      },
      {
        id: "two",
        accountId: "seller-a",
        commodity: "iron",
        book: "world",
        units: 10,
        maximumUnitPrice: 1,
        fairShare: true,
      },
    ];
    const input = { ...base, offers: [base.offers[1]], orders };
    const baseline = settleProducerMarket({ ...input, blockedAccountPairs: undefined });
    const unrelated = settleProducerMarket({
      ...input,
      blockedAccountPairs: new Map([["x", new Set(["y"])]]),
    });
    const noMatch = settleProducerMarket(input);
    expect(unrelated.offers).toEqual(baseline.offers);
    expect(unrelated.orders).toEqual(baseline.orders);
    expect(noMatch.offers).toEqual(baseline.offers);
    expect(noMatch.orders).toEqual(baseline.orders);
    expect([...producerTrades(noMatch.tradeReceipt)]).toEqual([
      ...producerTrades(baseline.tradeReceipt),
    ]);
  });
  it("keeps local and spill fills from using blocked sellers in the receipt", () => {
    for (const spill of [false, true]) {
      const offers = base.offers.map((offer) => ({
        ...offer,
        book: spill ? "neighbor" : "world",
        countryId: "US",
        stateId: "US-X",
      }));
      const order = {
        id: "order",
        accountId: "buyer",
        commodity: spill ? "iron" : "freight",
        book: "world",
        units: 10,
        maximumUnitPrice: 1,
        countryId: "US",
        stateId: "US-X",
        ...(spill ? { spillBooks: ["neighbor"] } : {}),
      };
      const result = settleProducerMarket({
        ...base,
        offers: offers.map((offer) => ({ ...offer, commodity: order.commodity })),
        orders: [order],
      });
      expect(result.offers.find((offer) => offer.id === "a")?.soldUnits).toBe(0);
      expect(result.offers.find((offer) => offer.id === "b")?.soldUnits).toBe(10);
      expect([...producerTrades(result.tradeReceipt)].map((trade) => trade.offerId)).toEqual(["b"]);
    }
  });
  it("honors a signed reservation", () => {
    const result = settleProducerMarket({
      ...base,
      orders: [
        {
          id: "order",
          accountId: "buyer",
          commodity: "iron",
          book: "world",
          units: 10,
          maximumUnitPrice: 1,
          supplierOfferId: "a",
          contractUnitPrice: 1,
        },
      ],
    });
    expect(result.offers.find((offer) => offer.id === "a")?.soldUnits).toBe(10);
    expect([...producerTrades(result.tradeReceipt)].map((trade) => trade.offerId)).toEqual(["a"]);
  });
});
