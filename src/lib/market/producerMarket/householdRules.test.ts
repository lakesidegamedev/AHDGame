import { producerTrades } from "./rules";
import { describe, expect, it } from "vitest";
import { householdPurchaseOrders } from "./householdRules";
import { settleProducerMarket } from "./rules";

describe("funded household baskets", () => {
  it("keeps the complete price ladder and settles whole units within its original budget", () => {
    const spec = {
      accountId: "household",
      cash: 180,
      spendFraction: 1,
      products: [{ commodity: "vehicles", book: "world", maximumUnitPrice: 100, weight: 1 }],
      demandCurve: {},
    };
    const orders = householdPurchaseOrders({ ...spec, wholeUnits: true });
    expect(orders.map(({ wholeUnits, ...order }) => order)).toEqual(householdPurchaseOrders(spec));
    expect(orders.every((order) => order.wholeUnits)).toBe(true);
    expect(orders.every((order) => order.spendGroup?.maximumSpend === 180)).toBe(true);

    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "household", cash: 180 },
        { id: "supplier", cash: 0 },
      ],
      orders,
      offers: [
        {
          id: "vehicles",
          accountId: "supplier",
          commodity: "vehicles",
          book: "world",
          units: 10,
          unitPrice: 55,
        },
      ],
    });
    expect(
      [...producerTrades(result.tradeReceipt)].reduce((sum, trade) => sum + trade.units, 0)
    ).toBe(3);
    expect(
      result.accounts.find((account) => account.id === "household")!.cash
    ).toBeGreaterThanOrEqual(0);
  });

  it("buys a whole unit when the direct and store orders each afford a fraction", () => {
    const orders = householdPurchaseOrders({
      accountId: "household",
      cash: 1.25,
      spendFraction: 1,
      products: [{ commodity: "food", book: "world", maximumUnitPrice: 1, weight: 1 }],
      stores: { markup: 0.15, coverage: 1 },
      wholeUnits: true,
    });
    expect(orders).toHaveLength(2);
    expect(orders.every((order) => order.units > 0 && order.units < 1)).toBe(true);
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "household", cash: 1.25 },
        { id: "supplier", cash: 0 },
      ],
      orders,
      offers: [
        {
          id: "food",
          accountId: "supplier",
          commodity: "food",
          book: "world",
          units: 10,
          unitPrice: 1,
        },
      ],
    });
    expect(result.orders.reduce((sum, row) => sum + row.deliveredUnits, 0)).toBeCloseTo(1, 12);
    expect(result.orders.reduce((sum, row) => sum + row.cost, 0)).toBeCloseTo(1, 12);
  });

  it("allocates one real wallet across products and retains unspent cash when a supplier is absent", () => {
    const orders = householdPurchaseOrders({
      accountId: "household",
      cash: 100,
      spendFraction: 0.8,
      products: [
        { commodity: "food", book: "world", maximumUnitPrice: 2, weight: 1 },
        { commodity: "healthcare_services", book: "state:example", maximumUnitPrice: 4, weight: 1 },
      ],
    });
    expect(orders.reduce((sum, order) => sum + order.maximumSpend!, 0)).toBe(80);
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "household", cash: 100 },
        { id: "supplier", cash: 0 },
      ],
      orders,
      offers: [
        {
          id: "food",
          accountId: "supplier",
          commodity: "food",
          book: "world",
          units: 100,
          unitPrice: 1,
        },
      ],
    });
    // Cheaper food does not authorize spending the absent healthcare allocation.
    expect(result.accounts.find((account) => account.id === "household")!.cash).toBe(80);
    expect([...producerTrades(result.tradeReceipt)][0]).toMatchObject({
      units: 20,
      unitPrice: 1,
      amount: 20,
    });
  });

  it("caps an order independently from the wallet and rejects synthetic or duplicated budgets", () => {
    expect(() =>
      householdPurchaseOrders({
        accountId: "household",
        cash: 100,
        spendFraction: 1.1,
        products: [],
      })
    ).toThrow();
    const product = { commodity: "food", book: "world", maximumUnitPrice: 2, weight: 1 };
    expect(() =>
      householdPurchaseOrders({
        accountId: "household",
        cash: 100,
        spendFraction: 1,
        products: [product, product],
      })
    ).toThrow();
    const result = settleProducerMarket({
      turn: 1,
      accounts: [
        { id: "household", cash: 100 },
        { id: "supplier", cash: 0 },
      ],
      orders: [
        {
          id: "limited",
          accountId: "household",
          commodity: "food",
          book: "world",
          units: 100,
          maximumUnitPrice: 2,
          maximumSpend: 10,
        },
      ],
      offers: [
        {
          id: "food",
          accountId: "supplier",
          commodity: "food",
          book: "world",
          units: 100,
          unitPrice: 2,
        },
      ],
    });
    expect([...producerTrades(result.tradeReceipt)][0]).toMatchObject({ units: 5, amount: 10 });
  });
});
