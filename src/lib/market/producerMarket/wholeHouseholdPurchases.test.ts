import { describe, expect, it } from "vitest";
import { advanceProducerEconomy } from "./production";
import { producerTrades, settleProducerMarket } from "./rules";

describe("whole household purchases", () => {
  const accounts = [
    { id: "buyer", cash: 10 },
    { id: "first", cash: 0 },
    { id: "second", cash: 0 },
    { id: "later", cash: 10 },
  ];
  const offers = [
    {
      id: "first-offer",
      accountId: "first",
      commodity: "vehicles",
      book: "world",
      units: 0.6,
      unitPrice: 1,
    },
    {
      id: "second-offer",
      accountId: "second",
      commodity: "vehicles",
      book: "world",
      units: 0.55,
      unitPrice: 2,
    },
  ];
  const order = {
    id: "first-choice",
    accountId: "buyer",
    commodity: "vehicles",
    book: "world",
    units: 2,
    maximumUnitPrice: 2,
    wholeUnits: true as const,
  };

  it("settles one whole purchase across sellers at different prices and preserves the replay", () => {
    const result = settleProducerMarket({ turn: 1, accounts, offers, orders: [order] });
    expect(result.orders[0]?.deliveredUnits).toBeCloseTo(1, 10);
    expect(result.orders[0]?.cost).toBeCloseTo(1.4, 10);
    expect(result.offers[0]?.soldUnits).toBeCloseTo(0.6, 10);
    expect(result.offers[1]?.soldUnits).toBeCloseTo(0.4, 10);
    expect(result.accounts.find((account) => account.id === "buyer")?.cash).toBeCloseTo(8.6, 10);
    expect(result.accounts.find((account) => account.id === "second")?.cash).toBeCloseTo(0.8, 10);
    expect(result.prices[0]?.units).toBeCloseTo(1, 10);
    expect(result.prices[0]?.value).toBeCloseTo(1.4, 10);
    const trades = [...producerTrades(result.tradeReceipt)];
    expect(trades.map((trade) => trade.offerId)).toEqual(["first-offer", "second-offer"]);
    expect(trades.reduce((sum, trade) => sum + trade.units, 0)).toBeCloseTo(1, 10);
    expect(trades.reduce((sum, trade) => sum + trade.amount, 0)).toBeCloseTo(1.4, 10);
  });

  it("does not charge for a subunit purchase or change a later buyer's original supplier shares", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts,
      offers: offers.map((offer) => ({ ...offer, unitPrice: 1 })),
      orders: [
        { ...order, units: 0.55 },
        { ...order, id: "later-continuous", accountId: "later", units: 0.6, wholeUnits: undefined },
      ],
    });
    expect(result.orders[0]?.deliveredUnits).toBe(0);
    expect(result.orders[1]?.deliveredUnits).toBeCloseTo(0.6, 12);
    expect(result.accounts.find((account) => account.id === "buyer")?.cash).toBe(10);
    const trades = [...producerTrades(result.tradeReceipt)];
    expect(trades.every((trade) => trade.buyerAccountId === "later")).toBe(true);
    expect(trades).toHaveLength(result.tradeReceipt.tradeCount);
    expect(trades.reduce((sum, trade) => sum + trade.units, 0)).toBeCloseTo(0.6, 10);
    expect(trades[0]?.units).toBeCloseTo(0.6 * (0.6 / 1.15), 10);
  });
  it("combines store and direct purchases across books before rounding", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts,
      offers: [
        { ...offers[0], countryId: "CA" },
        { ...offers[1], book: "local", countryId: "CA" },
      ],
      orders: [
        { ...order, countryId: "US" },
        { ...order, id: "store", book: "local", storeRouted: true, countryId: "US" },
      ],
      trackCountryBooks: true,
    });
    expect(result.orders[0]?.deliveredUnits).toBeCloseTo(0.6);
    expect(result.orders[1]?.deliveredUnits).toBeCloseTo(0.4);
    expect(result.countryBooks?.find((row) => row.countryId === "CA")?.exports).toBeCloseTo(1);
    expect(result.countryBooks?.find((row) => row.countryId === "US")?.imports).toBeCloseTo(1);
    expect(result.prices.find((row) => row.book === "local")?.units).toBeCloseTo(0.4);
  });

  it("keeps the settled seller shares aligned with the receipt across overlapping routes", () => {
    const input = {
      turn: 1,
      accounts,
      offers: offers.map((offer) => ({ ...offer, units: 0.9, unitPrice: 1 })),
      orders: [
        { ...order, fairShare: true, eligibleOfferIds: ["first-offer", "second-offer"] },
        {
          ...order,
          id: "later-continuous",
          accountId: "later",
          units: 1,
          wholeUnits: undefined,
          fairShare: true,
          eligibleOfferIds: ["second-offer"],
        },
      ],
    };
    const continuous = settleProducerMarket({
      ...input,
      orders: input.orders.map(({ wholeUnits, ...order }) => order),
    });
    const result = settleProducerMarket(input);
    expect(continuous.orders[0]?.deliveredUnits).toBeGreaterThan(1);
    expect(result.orders[0]?.deliveredUnits).toBeCloseTo(1, 12);
    expect(result.orders[1]).toEqual(continuous.orders[1]);
    const trades = [...producerTrades(result.tradeReceipt)];
    for (const offer of result.offers) {
      const bySupplier = trades.filter((trade) => trade.offerId === offer.id);
      expect(offer.soldUnits).toBeCloseTo(
        bySupplier.reduce((sum, trade) => sum + trade.units, 0),
        12
      );
      expect(offer.revenue).toBeCloseTo(
        bySupplier.reduce((sum, trade) => sum + trade.amount, 0),
        12
      );
    }
  });

  it("releases grid dispatch and losses together with a partial energy purchase", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts,
      offers: [{ ...offers[0], countryId: "US", commodity: "energy", units: 10 }],
      orders: [{ ...order, countryId: "CA", commodity: "energy" }],
      trackCountryBooks: true,
      electricityNetwork: {
        mode: "enforced",
        version: "test",
        year: 2027,
        notes: [],
        links: [
          { id: "tie", from: "US", to: "CA", capacity: 2, loss: 0.1, name: "Tie", source: "test" },
        ],
      },
    });
    const dispatch = 1 / 0.9;
    const loss = dispatch - 1;
    const [trade] = [...producerTrades(result.tradeReceipt)];
    expect(trade.units).toBeCloseTo(1);
    expect(trade.dispatchedUnits).toBeCloseTo(dispatch);
    expect(result.orders[0]?.deliveredUnits).toBeCloseTo(1);
    expect(result.offers[0]?.soldUnits).toBeCloseTo(dispatch);
    expect(result.offers[0]?.revenue).toBeCloseTo(trade.amount);
    expect(result.countryBooks?.find((row) => row.countryId === "US")?.exports).toBeCloseTo(
      dispatch
    );
    expect(result.countryBooks?.find((row) => row.countryId === "CA")?.imports).toBeCloseTo(1);
    expect(result.electricity?.dispatched).toBeCloseTo(dispatch);
    expect(result.electricity?.delivered).toBeCloseTo(1);
    expect(result.electricity?.losses).toBeCloseTo(loss);
    expect(result.electricity?.lines[0]?.dispatched).toBeCloseTo(dispatch);
    expect(result.electricity?.lines[0]?.lossUnits).toBeCloseTo(loss);
  });
  it("commits whole purchases in the production result and keeps the unsold inventory", () => {
    const result = advanceProducerEconomy({
      turn: 1,
      accounts,
      maximumPlanningPasses: 1,
      carryLossByCommodity: {},
      households: [
        {
          accountId: "buyer",
          spendFraction: 1,
          products: [{ commodity: "vehicles", book: "world", maximumUnitPrice: 1, weight: 1 }],
          wholeUnits: true,
        },
      ],
      producers: [
        {
          id: "vehicle-plant",
          accountId: "first",
          capacityUnits: 1.15,
          activeFraction: 1,
          outputMultiplier: 1,
          inputs: [],
          outputs: [
            {
              commodity: "vehicles",
              book: "world",
              unitsPerOutput: 1,
              policy: { kind: "manual", unitPrice: 1 },
              referenceUnitPrice: 1,
              storable: true,
            },
          ],
          labourCost: 0,
          otherOperatingCost: 0,
          labourRecipientAccountId: "buyer",
          operatingRecipientAccountId: "buyer",
          inputStock: [],
          outputStock: [],
        },
      ],
    });
    expect(result.orderOutcomes[0]?.deliveredUnits).toBeCloseTo(1, 12);
    expect(result.producers[0]?.soldUnits).toBeCloseTo(1, 12);
    expect(result.producers[0]?.outputStock[0]?.units).toBeCloseTo(0.15, 12);
    expect(result.accounts.find((account) => account.id === "buyer")?.cash).toBeCloseTo(9, 12);
  });
});
