import { describe, expect, it, vi } from "vitest";
import { producerFillSpend, producerTrades, quoteProducer, settleProducerMarket } from "./rules";

vi.mock("./rustBridge", () => {
  throw new Error("Portable producer rules must load without the Rust host bridge");
});

describe("one funded producer market", () => {
  it("credits an actual small sale without subtracting rounded huge stock values to infer revenue", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "buyer", cash: 5 },
        { id: "seller", cash: 0 },
      ],
      offers: [
        {
          id: "stock",
          accountId: "seller",
          commodity: "goods",
          book: "world",
          units: 1e20,
          unitPrice: 5,
        },
      ],
      orders: [
        {
          id: "purchase",
          accountId: "buyer",
          commodity: "goods",
          book: "world",
          units: 1,
          maximumUnitPrice: 5,
        },
      ],
    });
    expect(result.accounts).toEqual([
      { id: "buyer", cash: 0 },
      { id: "seller", cash: 5 },
    ]);
    expect(result.offers[0]).toMatchObject({ soldUnits: 1, revenue: 5 });
    expect([...producerTrades(result.tradeReceipt)][0]).toMatchObject({ units: 1, amount: 5 });
  });

  it("matches individual supplier matching across pooled sales, own stock and intervening contracts", () => {
    let seed = 1587;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let example = 0; example < 100; example++) {
      const accounts = Array.from({ length: 5 }, (_, i) => ({
        id: `account:${i}`,
        cash: next() % 100,
      }));
      const offers = Array.from({ length: 15 }, (_, i) => ({
        id: `offer:${i}`,
        accountId: accounts[next() % 5].id,
        commodity: "goods",
        book: "world",
        units: next() % 20,
        unitPrice: next() % 5,
      }));
      const orders = Array.from({ length: 12 }, (_, i) => ({
        id: `order:${i}`,
        accountId: accounts[next() % 5].id,
        commodity: "goods",
        book: "world",
        units: next() % 25,
        maximumUnitPrice: Math.max(i % 3 === 0 ? 1 : 0, next() % 6),
        ...(i % 3 === 0
          ? { supplierOfferId: offers[next() % offers.length].id, contractUnitPrice: 1 }
          : {}),
      }));
      const pooled = settleProducerMarket({ turn: 1, accounts, offers, orders });
      const individual = settleProducerMarket({
        turn: 1,
        accounts,
        offers,
        orders: orders.map((order) => ({
          ...order,
          eligibleOfferIds: offers.map((offer) => offer.id),
        })),
      });
      for (let i = 0; i < accounts.length; i++)
        expect(pooled.accounts[i].cash).toBeCloseTo(individual.accounts[i].cash, 8);
      for (let i = 0; i < offers.length; i++) {
        expect(pooled.offers[i].deliveredUnits).toBeCloseTo(individual.offers[i].deliveredUnits, 8);
        expect(pooled.offers[i].revenue).toBeCloseTo(individual.offers[i].revenue, 8);
      }
      for (let i = 0; i < orders.length; i++) {
        expect(pooled.orders[i].deliveredUnits).toBeCloseTo(individual.orders[i].deliveredUnits, 8);
        expect(pooled.orders[i].cost).toBeCloseTo(individual.orders[i].cost, 8);
      }
      const trades = [...producerTrades(pooled.tradeReceipt)];
      expect(trades.reduce((sum, trade) => sum + trade.amount, 0)).toBeCloseTo(
        pooled.orders.reduce((sum, order) => sum + order.cost, 0),
        8
      );
    }
  });

  it("totals the same spend per order and per buyer as the expanded supplier trades", () => {
    let seed = 4211;
    let filledOrders = 0;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let example = 0; example < 100; example++) {
      const accounts = Array.from({ length: 6 }, (_, i) => ({
        id: `account:${i}`,
        cash: next() % 200,
      }));
      const offers = Array.from({ length: 20 }, (_, i) => ({
        id: `offer:${i}`,
        accountId: accounts[next() % 6].id,
        commodity: "goods",
        book: next() % 2 ? "world" : "state:A",
        units: next() % 20,
        unitPrice: 1 + (next() % 4),
      }));
      const orders = Array.from({ length: 16 }, (_, i) => ({
        id: `order:${i}`,
        accountId: accounts[next() % 6].id,
        commodity: "goods",
        book: next() % 2 ? "world" : "state:A",
        units: next() % 25,
        maximumUnitPrice: i % 4 === 0 ? 5 : 1 + (next() % 5),
        ...(i % 4 === 0
          ? { supplierOfferId: offers[next() % offers.length].id, contractUnitPrice: 2 }
          : i % 4 === 1
            ? { eligibleOfferIds: offers.filter(() => next() % 2).map((offer) => offer.id) }
            : {}),
      }));
      const { tradeReceipt } = settleProducerMarket({ turn: 1, accounts, offers, orders });
      const byOrder = new Map<string, number>();
      const byBuyer = new Map<string, number>();
      for (const trade of producerTrades(tradeReceipt)) {
        byOrder.set(trade.orderId, (byOrder.get(trade.orderId) ?? 0) + trade.amount);
        byBuyer.set(trade.buyerAccountId, (byBuyer.get(trade.buyerAccountId) ?? 0) + trade.amount);
      }
      const fillByOrder = new Map<string, number>();
      const fillByBuyer = new Map<string, number>();
      for (const spend of producerFillSpend(tradeReceipt)) {
        fillByOrder.set(spend.orderId, (fillByOrder.get(spend.orderId) ?? 0) + spend.amount);
        fillByBuyer.set(
          spend.buyerAccountId,
          (fillByBuyer.get(spend.buyerAccountId) ?? 0) + spend.amount
        );
      }
      expect([...fillByOrder.keys()].sort()).toEqual([...byOrder.keys()].sort());
      for (const [id, amount] of byOrder) expect(fillByOrder.get(id)).toBeCloseTo(amount, 8);
      expect([...fillByBuyer.keys()].sort()).toEqual([...byBuyer.keys()].sort());
      for (const [id, amount] of byBuyer) expect(fillByBuyer.get(id)).toBeCloseTo(amount, 8);
      filledOrders += byOrder.size;
    }
    expect(filledOrders).toBeGreaterThan(300);
  });

  it("uses the same delivered trade for seller revenue, buyer cost and the observed price", () => {
    const result = settleProducerMarket({
      turn: 7,
      accounts: [
        { id: "finance", cash: 0 },
        { id: "industry", cash: 150 },
      ],
      offers: [
        {
          id: "service",
          accountId: "finance",
          commodity: "financial_services",
          book: "world",
          units: 100,
          unitPrice: 2,
          deliverableUnits: 60,
        },
      ],
      orders: [
        {
          id: "input",
          accountId: "industry",
          commodity: "financial_services",
          book: "world",
          units: 100,
          maximumUnitPrice: 2,
        },
      ],
    });
    expect([...producerTrades(result.tradeReceipt)]).toEqual([
      expect.objectContaining({ units: 60, unitPrice: 2, amount: 120 }),
    ]);
    expect(result.offers[0]).toMatchObject({ deliveredUnits: 60, revenue: 120 });
    expect(result.orders[0]).toMatchObject({ deliveredUnits: 60, cost: 120 });
    expect(result.accounts).toEqual([
      { id: "finance", cash: 120 },
      { id: "industry", cash: 30 },
    ]);
    expect(result.prices[0]).toMatchObject({ unitPrice: 2, units: 60, value: 120 });
  });

  it("retains exact supplier trades in linear receipt space for a wide equal-price book", () => {
    const count = 300;
    const result = settleProducerMarket({
      turn: 1,
      accounts: Array.from({ length: count }, (_, i) => [
        { id: `buyer:${i}`, cash: 1 },
        { id: `seller:${i}`, cash: 0 },
      ]).flat(),
      offers: Array.from({ length: count }, (_, i) => ({
        id: `offer:${i}`,
        accountId: `seller:${i}`,
        commodity: "goods",
        book: "world",
        units: 1,
        unitPrice: 1,
      })),
      orders: Array.from({ length: count }, (_, i) => ({
        id: `order:${i}`,
        accountId: `buyer:${i}`,
        commodity: "goods",
        book: "world",
        units: 1,
        maximumUnitPrice: 1,
      })),
    });
    expect(result.tradeReceipt.fills).toHaveLength(count);
    expect(result.tradeReceipt.tradeCount).toBe(count * count);
    const sellers = new Map<string, number>();
    const buyers = new Map<string, number>();
    let tradeCount = 0;
    for (const trade of producerTrades(result.tradeReceipt)) {
      sellers.set(trade.sellerAccountId, (sellers.get(trade.sellerAccountId) ?? 0) + trade.amount);
      buyers.set(trade.buyerAccountId, (buyers.get(trade.buyerAccountId) ?? 0) + trade.amount);
      tradeCount++;
    }
    expect(tradeCount).toBe(result.tradeReceipt.tradeCount);
    for (const account of result.accounts) {
      if (account.id.startsWith("seller:"))
        expect(sellers.get(account.id)).toBeCloseTo(account.cash, 10);
      else expect(1 - buyers.get(account.id)!).toBeCloseTo(account.cash, 10);
    }
    expect(Buffer.byteLength(JSON.stringify(result.tradeReceipt))).toBeLessThan(150000);
  });

  it("honors a supplier contract price without duplicating public stock", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "contract-buyer", cash: 100 },
        { id: "public-buyer", cash: 100 },
      ],
      offers: [
        {
          id: "stock",
          accountId: "seller",
          commodity: "steel",
          book: "world",
          units: 10,
          unitPrice: 5,
        },
      ],
      orders: [
        {
          id: "a-public",
          accountId: "public-buyer",
          commodity: "steel",
          book: "world",
          units: 10,
          maximumUnitPrice: 5,
        },
        {
          id: "z-contract",
          accountId: "contract-buyer",
          commodity: "steel",
          book: "world",
          units: 6,
          maximumUnitPrice: 2,
          supplierOfferId: "stock",
          contractUnitPrice: 2,
        },
      ],
    });
    expect([...producerTrades(result.tradeReceipt)]).toMatchObject([
      { orderId: "z-contract", units: 6, unitPrice: 2, amount: 12 },
      { orderId: "a-public", units: 4, unitPrice: 5, amount: 20 },
    ]);
    expect(result.offers[0]).toMatchObject({ deliveredUnits: 10, revenue: 32 });
    expect(result.prices[0]).toMatchObject({ units: 10, value: 32, unitPrice: 3.2 });
  });

  it.each([0, 6])(
    "buys a supplier shortfall on the public book without double buying, contracted stock=%s",
    (contractedStock) => {
      const quantityGroup = { id: "steel-input", maximumUnits: 10 };
      const result = settleProducerMarket({
        turn: 1,
        accounts: [
          { id: "buyer", cash: 100 },
          { id: "contract-seller", cash: 0 },
          { id: "public-seller", cash: 0 },
        ],
        offers: [
          {
            id: "contract-stock",
            accountId: "contract-seller",
            commodity: "steel",
            book: "world",
            units: contractedStock,
            unitPrice: 5,
          },
          {
            id: "public-stock",
            accountId: "public-seller",
            commodity: "steel",
            book: "world",
            units: 10,
            unitPrice: 3,
          },
        ],
        orders: [
          {
            id: "reserved",
            accountId: "buyer",
            commodity: "steel",
            book: "world",
            units: 6,
            maximumUnitPrice: 2,
            supplierOfferId: "contract-stock",
            contractUnitPrice: 2,
            quantityGroup,
          },
          {
            id: "fallback",
            accountId: "buyer",
            commodity: "steel",
            book: "world",
            units: 10,
            maximumUnitPrice: 3,
            quantityGroup,
          },
        ],
      });
      expect(result.orders.reduce((sum, order) => sum + order.deliveredUnits, 0)).toBe(10);
      expect(result.orders.reduce((sum, order) => sum + order.cost, 0)).toBe(
        contractedStock * 2 + (10 - contractedStock) * 3
      );
    }
  );

  it("rejects an unnamed contract price or one above the buyer's limit", () => {
    const base = { turn: 1, accounts: [{ id: "buyer", cash: 10 }], offers: [] };
    const order = {
      id: "order",
      accountId: "buyer",
      commodity: "goods",
      book: "world",
      units: 1,
      maximumUnitPrice: 1,
    };
    expect(() =>
      settleProducerMarket({ ...base, orders: [{ ...order, contractUnitPrice: 0.5 }] })
    ).toThrow("named supplier");
    expect(() =>
      settleProducerMarket({
        ...base,
        orders: [{ ...order, supplierOfferId: "seller", contractUnitPrice: 2 }],
      })
    ).toThrow("buyer limit");
  });

  it("cannot finance circular purchases from anticipated sale proceeds", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "a", cash: 0 },
        { id: "b", cash: 0 },
      ],
      offers: [
        {
          id: "a-goods",
          accountId: "a",
          commodity: "goods",
          book: "world",
          units: 10,
          unitPrice: 1,
        },
        {
          id: "b-goods",
          accountId: "b",
          commodity: "other",
          book: "world",
          units: 10,
          unitPrice: 1,
        },
      ],
      orders: [
        {
          id: "a-order",
          accountId: "a",
          commodity: "other",
          book: "world",
          units: 10,
          maximumUnitPrice: 1,
        },
        {
          id: "b-order",
          accountId: "b",
          commodity: "goods",
          book: "world",
          units: 10,
          maximumUnitPrice: 1,
        },
      ],
    });
    expect([...producerTrades(result.tradeReceipt)]).toEqual([]);
    expect(result.prices).toEqual([]);
  });

  it("shares one opening cash budget across commodities and never charges an input twice", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "buyer", cash: 10 },
        { id: "seller", cash: 0 },
      ],
      offers: ["energy", "software"].map((commodity) => ({
        id: commodity,
        accountId: "seller",
        commodity,
        book: "world",
        units: 10,
        unitPrice: 1,
      })),
      orders: ["energy", "software"].map((commodity) => ({
        id: commodity,
        accountId: "buyer",
        commodity,
        book: "world",
        units: 10,
        maximumUnitPrice: 1,
      })),
    });
    expect(result.orders.reduce((n, o) => n + o.cost, 0)).toBe(10);
    expect(result.offers.reduce((n, o) => n + o.revenue, 0)).toBe(10);
    expect(result.accounts.reduce((n, a) => n + a.cash, 0)).toBe(10);
  });

  it("keeps local services and supplier reservations in their eligible books", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "buyer", cash: 10 },
        { id: "seller", cash: 0 },
      ],
      offers: [
        {
          id: "rent",
          accountId: "seller",
          commodity: "real_estate_services",
          book: "state:A",
          units: 10,
          unitPrice: 1,
        },
      ],
      orders: [
        {
          id: "remote",
          accountId: "buyer",
          commodity: "real_estate_services",
          book: "state:B",
          units: 10,
          maximumUnitPrice: 1,
        },
      ],
    });
    expect([...producerTrades(result.tradeReceipt)]).toEqual([]);
  });

  it("moves genuine own supply without moving cash or manufacturing a market price", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [{ id: "group", cash: 0 }],
      offers: [
        {
          id: "output",
          accountId: "group",
          commodity: "steel",
          book: "world",
          units: 4,
          unitPrice: 2,
        },
      ],
      orders: [
        {
          id: "input",
          accountId: "group",
          commodity: "steel",
          book: "world",
          units: 9,
          maximumUnitPrice: 2,
          supplierOfferId: "output",
        },
      ],
    });
    expect([...producerTrades(result.tradeReceipt)][0]).toMatchObject({
      kind: "internalTransfer",
      units: 4,
      unitPrice: 0,
      amount: 0,
    });
    expect(result.offers[0].revenue).toBe(0);
    expect(result.orders[0].cost).toBe(0);
    expect(result.accounts[0].cash).toBe(0);
    expect(result.prices).toEqual([]);
  });

  describe("own sites first (tickets 1755, 1757)", () => {
    // An outside order whose id sorts before the company's own order would buy
    // the company's stock out before the own fill ran.
    const market = (ownSitesFirst: boolean) =>
      settleProducerMarket({
        turn: 1,
        accounts: [
          { id: "corp", cash: 0 },
          { id: "rival", cash: 1_000 },
        ],
        offers: [
          {
            id: "far",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 5,
            unitPrice: 50,
            countryId: "JP",
            stateId: "KAN",
          },
          {
            id: "near",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 5,
            unitPrice: 50,
            countryId: "US",
            stateId: "WI",
          },
        ],
        orders: [
          {
            id: "a-rival",
            accountId: "rival",
            commodity: "energy",
            book: "world",
            units: 10,
            maximumUnitPrice: 60,
            countryId: "US",
          },
          {
            id: "b-corp-mine",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 4,
            maximumUnitPrice: 60,
            countryId: "US",
            stateId: "WI",
          },
        ],
        ...(ownSitesFirst ? { ownSitesFirst: true } : {}),
      });

    it("off: an earlier outside order takes the company's stock first", () => {
      const result = market(false);
      const mine = result.orders.find((o) => o.id === "b-corp-mine")!;
      expect(mine.deliveredUnits).toBe(0);
    });

    it("on: own sites are served first, nearest seller first, and the rest sells", () => {
      const result = market(true);
      const mine = result.orders.find((o) => o.id === "b-corp-mine")!;
      expect(mine.deliveredUnits).toBeCloseTo(4, 9);
      expect(mine.cost).toBe(0);
      const near = result.offers.find((o) => o.id === "near")!;
      const far = result.offers.find((o) => o.id === "far")!;
      expect(near.internalDeliveredUnits).toBeCloseTo(4, 9);
      expect(far.internalDeliveredUnits).toBe(0);
      expect(near.soldUnits + far.soldUnits).toBeCloseTo(6, 9);
      const trades = [...producerTrades(result.tradeReceipt)];
      const internal = trades.filter((t) => t.kind === "internalTransfer");
      expect(internal).toHaveLength(1);
      expect(internal[0]).toMatchObject({ offerId: "near", units: 4, amount: 0 });
      expect(trades.reduce((n, t) => n + t.units, 0)).toBeCloseTo(10, 9);
    });

    it("on: falls back to the same country, then abroad", () => {
      const result = settleProducerMarket({
        turn: 1,
        accounts: [{ id: "corp", cash: 0 }],
        offers: [
          {
            id: "jp",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 5,
            unitPrice: 1,
            countryId: "JP",
            stateId: "KAN",
          },
          {
            id: "la",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 2,
            unitPrice: 1,
            countryId: "US",
            stateId: "LA",
          },
        ],
        orders: [
          {
            id: "wi",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 4,
            maximumUnitPrice: 1,
            countryId: "US",
            stateId: "WI",
          },
        ],
        ownSitesFirst: true,
      });
      expect(result.offers.find((o) => o.id === "la")!.internalDeliveredUnits).toBeCloseTo(2, 9);
      expect(result.offers.find((o) => o.id === "jp")!.internalDeliveredUnits).toBeCloseTo(2, 9);
      const trades = [...producerTrades(result.tradeReceipt)];
      expect(trades.map((t) => [t.offerId, t.units])).toEqual([
        ["la", 2],
        ["jp", 2],
      ]);
    });

    it("market first (issue 5505): outside buyers clear the company's output before its own sites", () => {
      const market = (marketFirst: boolean) =>
        settleProducerMarket({
          turn: 1,
          accounts: [
            { id: "corp", cash: 100 },
            { id: "outside", cash: 100 },
          ],
          offers: [
            {
              id: "own",
              accountId: "corp",
              commodity: "energy",
              book: "world",
              units: 5,
              unitPrice: 1,
            },
          ],
          orders: [
            {
              id: "a-corp",
              accountId: "corp",
              commodity: "energy",
              book: "world",
              units: 4,
              maximumUnitPrice: 2,
            },
            {
              id: "b-outside",
              accountId: "outside",
              commodity: "energy",
              book: "world",
              units: 4,
              maximumUnitPrice: 2,
            },
          ],
          ownSitesFirst: true,
          ...(marketFirst ? { marketFirstAccounts: ["corp"] } : {}),
        });
      const own = market(false);
      expect(own.offers.find((o) => o.id === "own")!.internalDeliveredUnits).toBeCloseTo(4, 9);
      expect(own.offers.find((o) => o.id === "own")!.soldUnits).toBeCloseTo(1, 9);
      const first = market(true);
      // The outside buyer takes 4 at the ask; the company's own site gets the 1 left, free.
      expect(first.offers.find((o) => o.id === "own")!.soldUnits).toBeCloseTo(4, 9);
      expect(first.offers.find((o) => o.id === "own")!.internalDeliveredUnits).toBeCloseTo(1, 9);
      expect(first.orders.find((o) => o.id === "a-corp")!.deliveredUnits).toBeCloseTo(1, 9);
    });

    it("market first: no own output left means the company buys from other sellers", () => {
      const result = settleProducerMarket({
        turn: 1,
        accounts: [
          { id: "corp", cash: 100 },
          { id: "outside", cash: 100 },
          { id: "seller", cash: 0 },
        ],
        offers: [
          {
            id: "own",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 2,
            unitPrice: 1,
          },
          {
            id: "other",
            accountId: "seller",
            commodity: "energy",
            book: "world",
            units: 5,
            unitPrice: 1.5,
          },
        ],
        orders: [
          {
            id: "a-corp",
            accountId: "corp",
            commodity: "energy",
            book: "world",
            units: 3,
            maximumUnitPrice: 2,
          },
          {
            id: "b-outside",
            accountId: "outside",
            commodity: "energy",
            book: "world",
            units: 2,
            maximumUnitPrice: 2,
          },
        ],
        ownSitesFirst: true,
        marketFirstAccounts: ["corp"],
      });
      expect(result.offers.find((o) => o.id === "own")!.soldUnits).toBeCloseTo(2, 9);
      expect(result.offers.find((o) => o.id === "other")!.soldUnits).toBeCloseTo(3, 9);
      expect(result.orders.find((o) => o.id === "a-corp")!.deliveredUnits).toBeCloseTo(3, 9);
    });

    it("on: a named supplier contract still reserves before own supply", () => {
      const result = settleProducerMarket({
        turn: 1,
        accounts: [
          { id: "corp", cash: 100 },
          { id: "supplier", cash: 0 },
        ],
        offers: [
          {
            id: "own",
            accountId: "corp",
            commodity: "steel",
            book: "world",
            units: 5,
            unitPrice: 1,
          },
          {
            id: "contracted",
            accountId: "supplier",
            commodity: "steel",
            book: "world",
            units: 5,
            unitPrice: 2,
          },
        ],
        orders: [
          {
            id: "reserved",
            accountId: "corp",
            commodity: "steel",
            book: "world",
            units: 3,
            maximumUnitPrice: 2,
            supplierOfferId: "contracted",
            contractUnitPrice: 2,
            priority: 1,
            quantityGroup: { id: "g", maximumUnits: 3 },
          },
          {
            id: "public",
            accountId: "corp",
            commodity: "steel",
            book: "world",
            units: 3,
            maximumUnitPrice: 2,
            quantityGroup: { id: "g", maximumUnits: 3 },
          },
        ],
        ownSitesFirst: true,
      });
      expect(result.offers.find((o) => o.id === "contracted")!.soldUnits).toBeCloseTo(3, 9);
      expect(result.offers.find((o) => o.id === "own")!.internalDeliveredUnits).toBe(0);
    });
  });

  it("rejects non-finite, duplicated and unbacked participant inputs", () => {
    expect(() =>
      settleProducerMarket({
        turn: 0,
        accounts: [{ id: "a", cash: Infinity }],
        offers: [],
        orders: [],
      })
    ).toThrow();
    expect(() =>
      settleProducerMarket({
        turn: 0,
        accounts: [
          { id: "a", cash: 1 },
          { id: "a", cash: 1 },
        ],
        offers: [],
        orders: [],
      })
    ).toThrow();
    expect(() =>
      settleProducerMarket({
        turn: 0,
        accounts: [],
        offers: [
          {
            id: "x",
            accountId: "missing",
            commodity: "goods",
            book: "world",
            units: 1,
            unitPrice: 1,
          },
        ],
        orders: [],
      })
    ).toThrow();
  });
});

describe("quote policies", () => {
  const basis = {
    referenceUnitPrice: 10,
    variableUnitCost: 4,
    fixedCost: 200,
    offeredUnits: 100,
    demand: [{ units: 200, maximumUnitPrice: 20 }],
    competitors: [{ units: 200, unitPrice: 10 }],
  };

  it("models the premium-price cliff without a catastrophic aggregate glut", () => {
    expect(quoteProducer({ ...basis, policy: { kind: "manual", unitPrice: 12 } })).toMatchObject({
      expectedSoldUnits: 0,
      expectedProfit: -600,
    });
    expect(quoteProducer({ ...basis, policy: { kind: "manual", unitPrice: 9 } })).toMatchObject({
      expectedSoldUnits: 100,
      expectedProfit: 300,
    });
  });

  it("prices payroll and inputs for finance and industry without a sector allowlist", () => {
    const quote = quoteProducer({ ...basis, policy: { kind: "costPlus", markup: 0.1 } });
    expect(quote.unitPrice).toBeCloseTo(6.6);
    expect(quote.breakEvenUnitPrice).toBe(6);
    expect(quote.expectedProfit).toBeCloseTo(60);
  });

  it("automatically chooses a demand-tested price rather than treating cost as guaranteed demand", () => {
    const quote = quoteProducer({ ...basis, policy: { kind: "automatic", targetMarkup: 0.1 } });
    expect(quote.unitPrice).toBeCloseTo(10);
    expect(quote.expectedSoldUnits).toBeCloseTo(200 / 3);
    expect(quote.expectedProfit).toBeCloseTo(2000 / 3 - 600);
  });

  it("matches an independent price-level oracle across heterogeneous books", () => {
    let state = 731;
    const next = (limit: number) => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state % limit;
    };
    for (let run = 0; run < 100; run++) {
      const demand = Array.from({ length: 20 }, () => ({
        units: next(100),
        maximumUnitPrice: next(21),
      }));
      const competitors = Array.from({ length: 20 }, () => ({
        units: next(100),
        unitPrice: next(21),
      }));
      const candidates = [
        ...new Set([
          10,
          11,
          ...demand.map((d) => d.maximumUnitPrice),
          ...competitors.map((c) => c.unitPrice),
        ]),
      ].filter((price) => price <= 11);
      const oracle = candidates
        .map((price) => {
          const wanted = demand
            .filter((d) => d.maximumUnitPrice >= price)
            .reduce((sum, d) => sum + d.units, 0);
          const cheaper = competitors
            .filter((c) => c.unitPrice < price)
            .reduce((sum, c) => sum + c.units, 0);
          const tied =
            100 +
            competitors.filter((c) => c.unitPrice === price).reduce((sum, c) => sum + c.units, 0);
          const sold = Math.min(100, (Math.max(0, wanted - cheaper) * 100) / tied);
          return { unitPrice: price, expectedSoldUnits: sold, expectedProfit: sold * price - 600 };
        })
        .sort((a, b) => b.expectedProfit - a.expectedProfit || a.unitPrice - b.unitPrice)[0];
      const quote = quoteProducer({
        ...basis,
        demand,
        competitors,
        policy: { kind: "automatic", targetMarkup: 0.1 },
      });
      expect(quote.unitPrice).toBeCloseTo(oracle.unitPrice, 10);
      expect(quote.expectedSoldUnits).toBeCloseTo(oracle.expectedSoldUnits, 10);
      expect(quote.expectedProfit).toBeCloseTo(oracle.expectedProfit, 10);
    }
  });

  describe("buyer tie-break (producerAskBuyerTieStage)", () => {
    // Turn 700, US food: other plants' input ceilings sat 0.1 above the household
    // ceiling, every automatic seller posted the higher one, and households bought none.
    const food = {
      referenceUnitPrice: 707.49,
      clearingUnitPrice: 901.29,
      variableUnitCost: 300,
      fixedCost: 5000,
      offeredUnits: 60,
      demand: [
        { units: 494_000, maximumUnitPrice: 884.2625 },
        { units: 2_000, maximumUnitPrice: 884.3625 },
        { units: 18_000, maximumUnitPrice: 2288.425 },
      ],
      competitors: [{ units: 38_000, unitPrice: 901.29 }],
      policy: { kind: "automatic" as const, targetMarkup: 0 },
    };

    it("without it, posts just above the household ceiling", () => {
      expect(quoteProducer(food).unitPrice).toBeCloseTo(884.3625, 6);
    });

    it("with it, posts where the households can buy", () => {
      const quote = quoteProducer({ ...food, buyerTieBreak: true });
      expect(quote.unitPrice).toBeCloseTo(884.2625, 6);
      expect(quote.expectedSoldUnits).toBeCloseTo(60);
    });

    it("does not give up more than the profit share for reach", () => {
      const quote = quoteProducer({
        ...basis,
        competitors: [],
        demand: [
          { units: 1000, maximumUnitPrice: 8 },
          { units: 100, maximumUnitPrice: 10 },
        ],
        policy: { kind: "automatic", targetMarkup: 0 },
        buyerTieBreak: true,
      });
      expect(quote.unitPrice).toBe(10);
    });

    // Turn 708, US food: opening quotes at the shortage step (925.9), household
    // ceilings 889.94, another country's input ceilings 913.12, 2.6% apart.
    const food708 = {
      ...food,
      clearingUnitPrice: 925.9,
      offeredUnits: 50,
      demand: [
        { units: 444_000, maximumUnitPrice: 889.94 },
        { units: 3_000, maximumUnitPrice: 913.12 },
        { units: 17_000, maximumUnitPrice: 2288.425 },
      ],
      competitors: [{ units: 48_000, unitPrice: 925.9 }],
      buyerTieBreak: true,
    };

    it("stage 1 alone still posts above the households when the gap is wider than the band", () => {
      expect(quoteProducer(food708).unitPrice).toBeCloseTo(913.12, 6);
    });

    it("with competitors matching, posts where the households can buy", () => {
      const quote = quoteProducer({ ...food708, competitorsMatch: true });
      expect(quote.unitPrice).toBeCloseTo(889.94, 6);
      expect(quote.expectedSoldUnits).toBeCloseTo(50);
    });

    it("with competitors matching, still takes a higher price that buyers can absorb", () => {
      const quote = quoteProducer({
        ...basis,
        demand: [
          { units: 50, maximumUnitPrice: 8 },
          { units: 1000, maximumUnitPrice: 12 },
        ],
        competitors: [{ units: 300, unitPrice: 12 }],
        policy: { kind: "automatic", targetMarkup: 0.2 },
        competitorsMatch: true,
      });
      expect(quote.unitPrice).toBe(12);
    });

    it("leaves manual and cost-plus prices alone", () => {
      expect(
        quoteProducer({
          ...food,
          policy: { kind: "manual", unitPrice: 884.3625 },
          buyerTieBreak: true,
        }).unitPrice
      ).toBe(884.3625);
    });
  });

  it("never asks above the market reference plus markup when profitable, and floors at cost when inputs exceed market", () => {
    const profitable = quoteProducer({
      ...basis,
      demand: [{ units: 1000, maximumUnitPrice: 40 }],
      competitors: [],
      variableUnitCost: 5,
      policy: { kind: "automatic", targetMarkup: 0.2 },
    });
    expect(profitable.unitPrice).toBeCloseTo(12);

    const underwater = quoteProducer({
      ...basis,
      demand: [{ units: 1000, maximumUnitPrice: 40 }],
      competitors: [],
      variableUnitCost: 30,
      policy: { kind: "automatic", targetMarkup: 0.2 },
    });
    expect(underwater.unitPrice).toBeCloseTo(30);

    // Severe sell-through collapse releases costFloor so a tiny residual sale
    // cannot pin an automatic seller above clearing forever, while preserving markup.
    const released = quoteProducer({
      ...basis,
      demand: [{ units: 1000, maximumUnitPrice: 40 }],
      competitors: [],
      variableUnitCost: 30,
      lowSellThroughLastTurn: true,
      policy: { kind: "automatic", targetMarkup: 0.2 },
    });
    expect(released.unitPrice).toBeCloseTo(12);
  });

  describe("automatic asks follow last turn's clearing", () => {
    // A short book where every buyer bids high: the estimate alone would take the
    // ceiling, so these pin where the ceiling sits.
    const short = {
      ...basis,
      referenceUnitPrice: 47.84,
      variableUnitCost: 20,
      fixedCost: 0,
      demand: [{ units: 1000, maximumUnitPrice: 60 }],
      competitors: [],
    };

    it("asks the clearing price when the reference sits above it", () => {
      const quote = quoteProducer({
        ...short,
        clearingUnitPrice: 35.39,
        policy: { kind: "automatic", targetMarkup: 0 },
      });
      expect(quote.unitPrice).toBeCloseTo(35.39);
    });

    it("applies the markup to the clearing price, not the reference", () => {
      const quote = quoteProducer({
        ...short,
        clearingUnitPrice: 35.39,
        policy: { kind: "automatic", targetMarkup: 0.1 },
      });
      expect(quote.unitPrice).toBeCloseTo(35.39 * 1.1);
    });

    it("measures a posture from the slow anchor, not a clearing it set itself", () => {
      const quote = quoteProducer({
        ...short,
        demand: [{ units: 1000, maximumUnitPrice: 60 }],
        clearingUnitPrice: 28,
        postureAnchorUnitPrice: 35,
        policy: { kind: "automatic", targetMarkup: -0.2 },
      });
      expect(quote.unitPrice).toBeCloseTo(35 * 0.8);
      expect(
        quoteProducer({
          ...short,
          clearingUnitPrice: 28,
          postureAnchorUnitPrice: 35,
          policy: { kind: "automatic", targetMarkup: 0.1 },
        }).unitPrice
      ).toBeCloseTo(35 * 1.1);
    });

    it("keeps an automatic seller on the clearing even when an anchor exists", () => {
      const quote = quoteProducer({
        ...short,
        clearingUnitPrice: 28,
        postureAnchorUnitPrice: 35,
        policy: { kind: "automatic", targetMarkup: 0 },
      });
      expect(quote.unitPrice).toBeCloseTo(28);
    });

    it("falls back to the reference when nothing cleared", () => {
      expect(
        quoteProducer({ ...short, policy: { kind: "automatic", targetMarkup: 0.1 } }).unitPrice
      ).toBeCloseTo(47.84 * 1.1);
      expect(
        quoteProducer({
          ...short,
          clearingUnitPrice: 0,
          policy: { kind: "automatic", targetMarkup: 0.1 },
        }).unitPrice
      ).toBeCloseTo(47.84 * 1.1);
    });

    it("steps a seller that sold nothing down below its previous ask", () => {
      const policy = { kind: "automatic", targetMarkup: 0.2 } as const;
      // Last turn it asked the clearing plus markup, and buyers paid the clearing.
      const previous = quoteProducer({ ...short, clearingUnitPrice: 35.39, policy }).unitPrice;
      const next = quoteProducer({
        ...short,
        clearingUnitPrice: 35.39,
        soldNothingLastTurn: true,
        policy,
      }).unitPrice;
      expect(next).toBeLessThan(previous);
      expect(next).toBeLessThanOrEqual(35.39);
      // A falling book keeps pulling it down.
      expect(
        quoteProducer({ ...short, clearingUnitPrice: 30, soldNothingLastTurn: true, policy })
          .unitPrice
      ).toBeLessThanOrEqual(30);
    });

    it("keeps manual and cost-plus quotes off the clearing", () => {
      const manual = { kind: "manual", unitPrice: 50 } as const;
      expect(quoteProducer({ ...short, clearingUnitPrice: 35.39, policy: manual }).unitPrice).toBe(
        50
      );
      const costPlus = { kind: "costPlus", markup: 0.1 } as const;
      expect(
        quoteProducer({
          ...short,
          clearingUnitPrice: 35.39,
          soldNothingLastTurn: true,
          policy: costPlus,
        }).unitPrice
      ).toBeCloseTo(quoteProducer({ ...short, policy: costPlus }).unitPrice);
    });
  });

  it("does not report break-even when nothing can be produced", () => {
    expect(
      quoteProducer({ ...basis, offeredUnits: 0, policy: { kind: "automatic", targetMarkup: 0.1 } })
    ).toMatchObject({
      unitPrice: 11,
      breakEvenUnitPrice: null,
      expectedSoldUnits: 0,
      expectedProfit: -200,
    });
  });

  it("keeps the market ceiling ask when offeredUnits is zero or zero-floor demand is empty", () => {
    const zeroPlan = quoteProducer({
      ...basis,
      referenceUnitPrice: 30_000,
      clearingUnitPrice: 36_000,
      variableUnitCost: 0,
      costFloorUnitCost: 0,
      offeredUnits: 0,
      policy: { kind: "automatic", targetMarkup: 0 },
      buyerTieBreak: true,
    });
    expect(zeroPlan).toMatchObject({
      unitPrice: 36_000,
      breakEvenUnitPrice: null,
      expectedSoldUnits: 0,
      expectedProfit: -200,
    });

    const discountPosture = quoteProducer({
      ...basis,
      referenceUnitPrice: 30_000,
      clearingUnitPrice: 36_000,
      variableUnitCost: 0,
      costFloorUnitCost: 0,
      offeredUnits: 0,
      policy: { kind: "automatic", targetMarkup: -0.1 },
    });
    expect(discountPosture.unitPrice).toBeCloseTo(32_400, 6);

    for (const demand of [[], [{ units: 50, maximumUnitPrice: 0 }]]) {
      const noPayingDemand = quoteProducer({
        ...basis,
        referenceUnitPrice: 30_000,
        clearingUnitPrice: 36_000,
        variableUnitCost: 0,
        costFloorUnitCost: 0,
        offeredUnits: 100,
        demand,
        competitors: [{ units: 50, unitPrice: 15_000 }],
        policy: { kind: "automatic", targetMarkup: 0 },
        buyerTieBreak: true,
      });
      expect(noPayingDemand).toMatchObject({
        unitPrice: 36_000,
        expectedSoldUnits: 0,
        expectedProfit: -200,
      });
    }

    const freeCompetitor = quoteProducer({
      ...basis,
      referenceUnitPrice: 30_000,
      clearingUnitPrice: 36_000,
      variableUnitCost: 0,
      costFloorUnitCost: 0,
      offeredUnits: 100,
      demand: [{ units: 50, maximumUnitPrice: 36_000 }],
      competitors: [{ units: 100, unitPrice: 0 }],
      policy: { kind: "automatic", targetMarkup: 0 },
      buyerTieBreak: true,
    });
    expect(freeCompetitor.unitPrice).toBe(30_000);
  });
});

describe("country-tagged funded settlement", () => {
  const base = {
    accounts: [
      { id: "buyer-us", cash: 1_000 },
      { id: "buyer-uk", cash: 1_000 },
      { id: "seller-us", cash: 0 },
    ] as const,
    offers: [
      {
        id: "offer-us-low",
        accountId: "seller-us",
        commodity: "gas",
        book: "world",
        units: 10,
        unitPrice: 2,
        countryId: "US",
      },
      {
        id: "offer-us-high",
        accountId: "seller-us",
        commodity: "gas",
        book: "world",
        units: 10,
        unitPrice: 3,
        countryId: "US",
      },
    ] as const,
    orders: [
      {
        id: "order-us",
        accountId: "buyer-us",
        commodity: "gas",
        book: "world",
        units: 6,
        maximumUnitPrice: 3,
        countryId: "US",
      },
      {
        id: "order-uk",
        accountId: "buyer-uk",
        commodity: "gas",
        book: "world",
        units: 8,
        maximumUnitPrice: 3,
        countryId: "UK",
      },
    ] as const,
  };

  it("places supply, demand and executed cross-border units on each country", () => {
    const result = settleProducerMarket({ turn: 1, ...base, trackCountryBooks: true });
    const rows = new Map(
      (result.countryBooks ?? []).map((r) => [`${r.countryId}:${r.commodity}`, r])
    );
    expect(rows.get("US:gas")).toMatchObject({
      supply: 20,
      demand: 6,
      imports: 0,
      exports: 8,
    });
    expect(rows.get("UK:gas")).toMatchObject({ supply: 0, demand: 8, imports: 8, exports: 0 });
    // The book never invents a unit: every import is an export somewhere else.
    const imports = (result.countryBooks ?? []).reduce((n, r) => n + r.imports, 0);
    expect(imports).toBe(8);
  });

  it("counts a lower demand-curve step as demand only for what it bought (issue #5448)", () => {
    const withSteps = {
      ...base,
      orders: [
        ...base.orders,
        // Below every ask: buys nothing, so it must not read as a shortage.
        {
          id: "order-us-step-low",
          accountId: "buyer-us",
          commodity: "gas",
          book: "world",
          units: 50,
          maximumUnitPrice: 1,
          countryId: "US",
          demandStep: 2,
        },
        // At the low ask: buys what is left of the cheap offer.
        {
          id: "order-uk-step",
          accountId: "buyer-uk",
          commodity: "gas",
          book: "world",
          units: 5,
          maximumUnitPrice: 2,
          countryId: "UK",
          demandStep: 1,
        },
      ],
    };
    const result = settleProducerMarket({ turn: 1, ...withSteps, trackCountryBooks: true });
    const rows = new Map(
      (result.countryBooks ?? []).map((r) => [`${r.countryId}:${r.commodity}`, r])
    );
    const ukStep = result.orders.find((o) => o.id === "order-uk-step")!;
    expect(rows.get("US:gas")!.demand).toBe(6);
    expect(rows.get("UK:gas")!.demand).toBeCloseTo(8 + ukStep.deliveredUnits, 9);
    expect(result.orders.find((o) => o.id === "order-us-step-low")!.deliveredUnits).toBe(0);
  });

  it("tags replay legs and fills with the seller and buyer country", () => {
    const result = settleProducerMarket({ turn: 1, ...base, trackCountryBooks: true });
    const ukFills = result.tradeReceipt.fills.filter((f) => f.orderId === "order-uk");
    expect(ukFills).toHaveLength(1);
    expect(ukFills[0]).toMatchObject({
      sellerCountry: "US",
      buyerCountry: "UK",
      units: 8,
    });
    const crossBorder = [...producerTrades(result.tradeReceipt)].filter(
      (t) => t.sellerCountry !== t.buyerCountry
    );
    expect(crossBorder).toHaveLength(1);
    expect(crossBorder[0]).toMatchObject({
      sellerCountry: "US",
      buyerCountry: "UK",
      units: 8,
      amount: 16,
    });
  });

  it("splits a pooled fill across seller countries without changing its units", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "buyer", cash: 1_000 },
        { id: "seller-a", cash: 0 },
        { id: "seller-b", cash: 0 },
      ],
      offers: [
        {
          id: "a",
          accountId: "seller-a",
          commodity: "gas",
          book: "world",
          units: 10,
          unitPrice: 2,
          countryId: "US",
        },
        {
          id: "b",
          accountId: "seller-b",
          commodity: "gas",
          book: "world",
          units: 10,
          unitPrice: 2,
          countryId: "UK",
        },
      ],
      orders: [
        {
          id: "order",
          accountId: "buyer",
          commodity: "gas",
          book: "world",
          units: 10,
          maximumUnitPrice: 2,
          countryId: "FR",
        },
      ],
      trackCountryBooks: true,
    });
    expect(result.tradeReceipt.fills).toHaveLength(1);
    expect(result.tradeReceipt.fills[0].sellerCountry).toBeUndefined();
    expect(result.tradeReceipt.fills[0].buyerCountry).toBe("FR");
    const rows = new Map((result.countryBooks ?? []).map((r) => [r.countryId, r]));
    expect(rows.get("FR")!.imports).toBe(10);
    expect(rows.get("US")!.exports).toBe(5);
    expect(rows.get("UK")!.exports).toBe(5);
  });

  it("counts every reservation order as the state ledger does", () => {
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "buyer", cash: 1_000 },
        { id: "seller", cash: 0 },
      ],
      offers: [
        {
          id: "offer",
          accountId: "seller",
          commodity: "gas",
          book: "world",
          units: 10,
          unitPrice: 2,
          countryId: "US",
        },
      ],
      orders: [
        {
          id: "public",
          accountId: "buyer",
          commodity: "gas",
          book: "world",
          units: 10,
          maximumUnitPrice: 2,
          countryId: "UK",
          quantityGroup: { id: "group", maximumUnits: 10 },
        },
        {
          id: "reservation",
          accountId: "buyer",
          commodity: "gas",
          book: "world",
          units: 4,
          maximumUnitPrice: 2,
          countryId: "UK",
          quantityGroup: { id: "group", maximumUnits: 10 },
          supplierOfferId: "offer",
          contractUnitPrice: 2,
        },
      ],
      trackCountryBooks: true,
    });
    const uk = (result.countryBooks ?? []).find((r) => r.countryId === "UK")!;
    expect(uk.demand).toBe(14);
    expect(uk.imports).toBe(10);
  });

  it("ignores untagged rows and builds no book when tracking is off", () => {
    const untagged = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "buyer", cash: 10 },
        { id: "seller", cash: 0 },
      ],
      offers: [
        {
          id: "offer",
          accountId: "seller",
          commodity: "gas",
          book: "world",
          units: 1,
          unitPrice: 2,
        },
      ],
      orders: [
        {
          id: "order",
          accountId: "buyer",
          commodity: "gas",
          book: "world",
          units: 1,
          maximumUnitPrice: 2,
          countryId: "UK",
        },
      ],
      trackCountryBooks: true,
    });
    expect(untagged.countryBooks).toEqual([
      {
        countryId: "UK",
        commodity: "gas",
        supply: 0,
        demand: 1,
        imports: 0,
        exports: 0,
        requested: 1,
        funded: 1,
        filled: 1,
      },
    ]);
    expect(settleProducerMarket({ turn: 1, ...base }).countryBooks).toBeUndefined();
  });
});

describe("automatic ask with sell-through memory", () => {
  const basis = {
    referenceUnitPrice: 10,
    variableUnitCost: 4,
    fixedCost: 200,
    offeredUnits: 100,
    demand: [{ units: 200, maximumUnitPrice: 20 }],
    competitors: [{ units: 200, unitPrice: 10 }],
  };
  const policy = { kind: "automatic", targetMarkup: 0.5 } as const;
  const memory = { ask: 10, previousAsk: 9 };

  it("raises the ask above last turn's price after selling out", () => {
    const flat = quoteProducer({ ...basis, policy });
    const quote = quoteProducer({
      ...basis,
      policy,
      autoAsk: { memory, soldUnits: 100, offeredUnits: 100 },
    });
    expect(flat.unitPrice).toBeCloseTo(10);
    expect(quote.unitPrice).toBeGreaterThan(flat.unitPrice);
  });

  it("gives a rejected raise back to the previous ask", () => {
    const quote = quoteProducer({
      ...basis,
      policy,
      autoAsk: { memory, soldUnits: 40, offeredUnits: 100 },
    });
    expect(quote.unitPrice).toBeCloseTo(9);
  });

  it("holds through the deadband rather than chasing the book", () => {
    const quote = quoteProducer({
      ...basis,
      policy,
      autoAsk: { memory, soldUnits: 95, offeredUnits: 100 },
    });
    expect(quote.unitPrice).toBeCloseTo(10);
  });

  it("keeps the estimator when no memory is passed", () => {
    const quote = quoteProducer({
      ...basis,
      policy,
      autoAsk: { memory: null, soldUnits: 100, offeredUnits: 100 },
    });
    expect(quote.unitPrice).toBeCloseTo(10);
  });

  it("bounds a sell-out by the reference price when its own sales lifted the clearing", () => {
    // Clearing 30 is the plant's own raises feeding back; reference 10 with a
    // 50% markup caps the controller at 15 instead of 45.
    const soldOut = { memory: { ask: 20, previousAsk: 18 }, soldUnits: 100, offeredUnits: 100 };
    const quote = quoteProducer({ ...basis, clearingUnitPrice: 30, policy, autoAsk: soldOut });
    expect(quote.unitPrice).toBeCloseTo(15);
  });

  it("treats a zero ceiling as a cap, not as unbounded", () => {
    const soldOut = { memory: { ask: 50, previousAsk: 50 }, soldUnits: 100, offeredUnits: 100 };
    const noAnchor = quoteProducer({ ...basis, referenceUnitPrice: 0, policy, autoAsk: soldOut });
    const fullDiscount = quoteProducer({
      ...basis,
      clearingUnitPrice: 10,
      policy: { kind: "automatic", targetMarkup: -1 },
      autoAsk: soldOut,
    });
    expect(noAnchor.unitPrice).toBe(0);
    expect(fullDiscount.unitPrice).toBe(0);
  });
});

describe("spend groups share one budget (#5451)", () => {
  it("never lets a ladder spend more than its group budget at mixed fill prices", () => {
    const group = { id: "hh:food", maximumSpend: 100 };
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "hh", cash: 10_000 },
        { id: "seller", cash: 0 },
      ],
      offers: [
        {
          id: "cheap",
          accountId: "seller",
          commodity: "food",
          book: "world",
          units: 5,
          unitPrice: 5,
        },
        {
          id: "dear",
          accountId: "seller",
          commodity: "food",
          book: "world",
          units: 50,
          unitPrice: 10,
        },
      ],
      orders: [
        // Top step: 10 units at up to 10, its own budget 100.
        {
          id: "top",
          accountId: "hh",
          commodity: "food",
          book: "world",
          units: 10,
          maximumUnitPrice: 10,
          maximumSpend: 100,
          spendGroup: group,
        },
        // Lower step: 5 more units at up to 5.
        {
          id: "step",
          accountId: "hh",
          commodity: "food",
          book: "world",
          units: 5,
          maximumUnitPrice: 5,
          maximumSpend: 25,
          spendGroup: group,
          demandStep: 1,
        },
      ],
    });
    const spent = result.orders.reduce((n, o) => n + o.cost, 0);
    expect(spent).toBeLessThanOrEqual(100 + 1e-9);
    // Without the shared group the two orders could spend 100 + 25.
    const ungrouped = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "hh", cash: 10_000 },
        { id: "seller", cash: 0 },
      ],
      offers: [
        {
          id: "cheap",
          accountId: "seller",
          commodity: "food",
          book: "world",
          units: 5,
          unitPrice: 5,
        },
        {
          id: "dear",
          accountId: "seller",
          commodity: "food",
          book: "world",
          units: 50,
          unitPrice: 10,
        },
      ],
      orders: [
        {
          id: "top",
          accountId: "hh",
          commodity: "food",
          book: "world",
          units: 10,
          maximumUnitPrice: 10,
          maximumSpend: 100,
        },
        {
          id: "step",
          accountId: "hh",
          commodity: "food",
          book: "world",
          units: 5,
          maximumUnitPrice: 5,
          maximumSpend: 25,
        },
      ],
    });
    expect(ungrouped.orders.reduce((n, o) => n + o.cost, 0)).toBeGreaterThan(100);
  });
});

describe("sell outside first (suggestion 427)", () => {
  const market = ({
    ownSitesFirst = true,
    flag = true,
    marketFirst = false,
    twoSites = false,
    ownWants = 6,
    outsideWants = 8,
  }: {
    ownSitesFirst?: boolean;
    flag?: boolean;
    marketFirst?: boolean;
    twoSites?: boolean;
    ownWants?: number;
    outsideWants?: number;
  } = {}) =>
    settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "corp", cash: 100 },
        { id: "outside", cash: 100 },
      ],
      offers: [
        {
          id: "sup-f",
          accountId: "corp",
          commodity: "steel",
          book: "world",
          units: twoSites ? 5 : 10,
          unitPrice: 1,
          ...(flag ? { sellOutsideFirst: true as const } : {}),
        },
        ...(twoSites
          ? [
              {
                id: "sup-u",
                accountId: "corp",
                commodity: "steel",
                book: "world",
                units: 5,
                unitPrice: 1,
              },
            ]
          : []),
      ],
      orders: [
        {
          id: "a-own-plant",
          accountId: "corp",
          commodity: "steel",
          book: "world",
          units: ownWants,
          maximumUnitPrice: 2,
        },
        {
          id: "b-outside",
          accountId: "outside",
          commodity: "steel",
          book: "world",
          units: outsideWants,
          maximumUnitPrice: 2,
        },
      ],
      ...(ownSitesFirst ? { ownSitesFirst: true } : {}),
      ...(marketFirst ? { marketFirstAccounts: ["corp"] } : {}),
    });
  const sold = (r: ReturnType<typeof market>, id: string) =>
    r.offers.find((o) => o.id === id)!.soldUnits;
  const internal = (r: ReturnType<typeof market>, id: string) =>
    r.offers.find((o) => o.id === id)!.internalDeliveredUnits;
  const delivered = (r: ReturnType<typeof market>, id: string) =>
    r.orders.find((o) => o.id === id)!.deliveredUnits;

  const replayConserves = (r: ReturnType<typeof market>) => {
    const byOffer = new Map<string, number>();
    for (const trade of producerTrades(r.tradeReceipt)) {
      // No sale is ever booked from a company to itself.
      if (trade.kind === "sale") expect(trade.buyerAccountId).not.toBe(trade.sellerAccountId);
      if (trade.kind === "internalTransfer") expect(trade.unitPrice).toBe(0);
      byOffer.set(trade.offerId, (byOffer.get(trade.offerId) ?? 0) + trade.units);
    }
    for (const offer of r.tradeReceipt.offers) {
      const result = r.offers.find((o) => o.id === offer.id)!;
      expect(byOffer.get(offer.id) ?? 0).toBeCloseTo(result.deliveredUnits, 9);
      expect(result.deliveredUnits).toBeLessThanOrEqual(offer.units + 1e-9);
    }
  };

  it("serves the outside buyer first and leaves the own plant the remainder, free", () => {
    const r = market();
    expect(sold(r, "sup-f")).toBeCloseTo(8, 9);
    expect(internal(r, "sup-f")).toBeCloseTo(2, 9);
    expect(delivered(r, "b-outside")).toBeCloseTo(8, 9);
    expect(delivered(r, "a-own-plant")).toBeCloseTo(2, 9);
    const own = r.tradeReceipt.fills.filter((f) => f.orderId === "a-own-plant");
    expect(own.every((f) => f.kind === "internalTransfer" && f.unitPrice === 0)).toBe(true);
    expect(r.accounts.find((a) => a.id === "corp")!.cash).toBeCloseTo(108, 9);
    replayConserves(r);
  });

  it("unset flag keeps today's result: the own plant is served first", () => {
    const r = market({ flag: false });
    expect(internal(r, "sup-f")).toBeCloseTo(6, 9);
    expect(sold(r, "sup-f")).toBeCloseTo(4, 9);
    expect(r.tradeReceipt.fills.some((f) => "skipOutsideFirst" in f)).toBe(false);
    replayConserves(r);
  });

  it("ignores the flag when own-sites-first is off", () => {
    const flagged = market({ ownSitesFirst: false });
    const plain = market({ ownSitesFirst: false, flag: false });
    expect(flagged.offers).toEqual(plain.offers);
    expect(flagged.orders).toEqual(plain.orders);
    expect(flagged.accounts).toEqual(plain.accounts);
    expect(flagged.tradeReceipt.fills).toEqual(plain.tradeReceipt.fills);
  });

  it("a company already on market priority behaves as before with the flag set", () => {
    const flagged = market({ marketFirst: true });
    const plain = market({ marketFirst: true, flag: false });
    expect(flagged.offers).toEqual(plain.offers);
    expect(flagged.orders).toEqual(plain.orders);
    expect(flagged.tradeReceipt.fills).toEqual(plain.tradeReceipt.fills);
  });

  it("a flagged and an unflagged site: the unflagged one serves the own plant, the flagged one waits", () => {
    const r = market({ twoSites: true, ownWants: 4, outsideWants: 10 });
    expect(internal(r, "sup-u")).toBeCloseTo(4, 9);
    expect(internal(r, "sup-f")).toBe(0);
    expect(sold(r, "sup-f")).toBeCloseTo(5, 9);
    expect(sold(r, "sup-u")).toBeCloseTo(1, 9);
    expect(delivered(r, "a-own-plant")).toBeCloseTo(4, 9);
    replayConserves(r);
  });

  it("the own plant still gets everything when outside demand is small", () => {
    const r = market({ outsideWants: 3 });
    expect(sold(r, "sup-f")).toBeCloseTo(3, 9);
    expect(internal(r, "sup-f")).toBeCloseTo(6, 9);
    expect(delivered(r, "a-own-plant")).toBeCloseTo(6, 9);
    replayConserves(r);
  });

  it("scopes sellOutsideFirst deferral to the flagged commodity lane instead of the whole account", () => {
    const r = settleProducerMarket({
      turn: 1,
      ownSitesFirst: true,
      accounts: [
        { id: "corp", cash: 1_000 },
        { id: "outside", cash: 1_000 },
        { id: "rival", cash: 0 },
      ],
      offers: [
        // Flagged sector on advertising
        {
          id: "corp-ads",
          accountId: "corp",
          commodity: "advertising",
          book: "world",
          units: 10,
          unitPrice: 5,
          countryId: "US",
          sellOutsideFirst: true,
        },
        {
          id: "rival-ads",
          accountId: "rival",
          commodity: "advertising",
          book: "world",
          units: 10,
          unitPrice: 5,
          countryId: "US",
        },
        // Unflagged steel on the same corp + scarce rival steel
        {
          id: "rival-steel",
          accountId: "rival",
          commodity: "steel",
          book: "world",
          units: 10,
          unitPrice: 5,
          countryId: "US",
        },
      ],
      orders: [
        // Both buyers want advertising (corp must skip Phase 1b and defer behind outside so it soaks
        // up its own leftover 6 ads for free instead of buying rival-ads in Phase 1b!).
        {
          id: "corp-buy-ads",
          accountId: "corp",
          commodity: "advertising",
          book: "world",
          units: 6,
          maximumUnitPrice: 10,
          countryId: "US",
          homeCountryFirst: true,
          fairShare: true,
        },
        {
          id: "outside-buy-ads",
          accountId: "outside",
          commodity: "advertising",
          book: "world",
          units: 4,
          maximumUnitPrice: 10,
          countryId: "US",
          homeCountryFirst: true,
          fairShare: true,
        },
        // Both buyers compete for steel (corp must NOT be deferred behind outside!).
        {
          id: "corp-buy-steel",
          accountId: "corp",
          commodity: "steel",
          book: "world",
          units: 10,
          maximumUnitPrice: 10,
          countryId: "US",
          fairShare: true,
        },
        {
          id: "outside-buy-steel",
          accountId: "outside",
          commodity: "steel",
          book: "world",
          units: 10,
          maximumUnitPrice: 10,
          countryId: "US",
          fairShare: true,
        },
      ],
    });
    // On advertising: outside bought 2 from corp-ads + 2 from rival-ads in Phase 1b, then corp took
    // all 6 of its own remaining corp-ads FREE (zero spent on rival-ads).
    expect(delivered(r, "corp-buy-ads")).toBeCloseTo(6, 9);
    expect(r.orders.find((o) => o.id === "corp-buy-ads")!.cost).toBeCloseTo(0, 9);
    expect(internal(r, "corp-ads")).toBeCloseTo(6, 9);
    // On steel: corp was NOT deferred, so fair-share splits rival-steel 5 / 5.
    expect(delivered(r, "corp-buy-steel")).toBeCloseTo(5, 9);
    expect(delivered(r, "outside-buy-steel")).toBeCloseTo(5, 9);
    replayConserves(r);
  });

  it("clears priority > 1 named reservations before homeCountryFirst and protects priority <= 1 reservation quantityGroups", () => {
    const r = settleProducerMarket({
      turn: 1,
      ownSitesFirst: true,
      accounts: [
        { id: "group-buyer", cash: 1_000 },
        { id: "contract-buyer", cash: 1_000 },
        { id: "outside-us", cash: 1_000 },
        { id: "group-seller", cash: 0 },
        { id: "partner-jp", cash: 0 },
        { id: "local-us", cash: 0 },
      ],
      offers: [
        {
          id: "offer-group-us",
          accountId: "group-seller",
          commodity: "steel",
          book: "world",
          units: 20,
          unitPrice: 10,
          countryId: "US",
        },
        {
          id: "offer-partner-jp",
          accountId: "partner-jp",
          commodity: "copper",
          book: "world",
          units: 20,
          unitPrice: 12,
          countryId: "JP",
        },
        {
          id: "offer-local-us-copper",
          accountId: "local-us",
          commodity: "copper",
          book: "world",
          units: 20,
          unitPrice: 11,
          countryId: "US",
        },
      ],
      orders: [
        // Outside US buyer sorts ahead of group-buyer and runs in Phase 1b homeCountryFirst.
        {
          id: "aaa-outside-steel",
          accountId: "outside-us",
          commodity: "steel",
          book: "world",
          units: 20,
          maximumUnitPrice: 15,
          priority: 1,
          countryId: "US",
          homeCountryFirst: true,
        },
        // Group reservation (priority 1.55) shares quantityGroup with open-market homeCountryFirst order.
        {
          id: "zzz-group-steel-res",
          accountId: "group-buyer",
          commodity: "steel",
          book: "world",
          units: 20,
          maximumUnitPrice: 15,
          priority: 1.55,
          supplierOfferId: "offer-group-us",
          countryId: "US",
          quantityGroup: { id: "qg-steel", maximumUnits: 20 },
        },
        {
          id: "zzz-group-steel-open",
          accountId: "group-buyer",
          commodity: "steel",
          book: "world",
          units: 20,
          maximumUnitPrice: 15,
          priority: 1,
          countryId: "US",
          homeCountryFirst: true,
          quantityGroup: { id: "qg-steel", maximumUnits: 20 },
        },
        // Lower-priority (priority 1) contract reservation shares quantityGroup with homeCountryFirst fallback.
        {
          id: "contract-copper-res",
          accountId: "contract-buyer",
          commodity: "copper",
          book: "world",
          units: 20,
          maximumUnitPrice: 15,
          priority: 1,
          supplierOfferId: "offer-partner-jp",
          contractUnitPrice: 8,
          countryId: "US",
          quantityGroup: { id: "qg-copper", maximumUnits: 20 },
        },
        {
          id: "contract-copper-open",
          accountId: "contract-buyer",
          commodity: "copper",
          book: "world",
          units: 20,
          maximumUnitPrice: 15,
          priority: 0,
          countryId: "US",
          homeCountryFirst: true,
          quantityGroup: { id: "qg-copper", maximumUnits: 20 },
        },
      ],
    });
    // Phase 0b clears zzz-group-steel-res ahead of aaa-outside-steel's Phase 1b.
    expect(delivered(r, "zzz-group-steel-res")).toBeCloseTo(20, 9);
    expect(delivered(r, "zzz-group-steel-open")).toBe(0);
    expect(delivered(r, "aaa-outside-steel")).toBe(0);
    // Pending priority-1 contract reservation blocks Phase 1b from draining qg-copper via local-us.
    expect(delivered(r, "contract-copper-res")).toBeCloseTo(20, 9);
    expect(r.orders.find((o) => o.id === "contract-copper-res")!.cost).toBeCloseTo(160, 9);
    expect(delivered(r, "contract-copper-open")).toBe(0);
    replayConserves(r);
  });
});
