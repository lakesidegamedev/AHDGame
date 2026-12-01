import { producerTrades } from "./rules";
import { describe, expect, it } from "vitest";
import { householdPurchaseOrders } from "./householdRules";
import { settleProducerMarket } from "./rules";

describe("funded household baskets", () => {
  it("carries fractional whole-unit demand down the price ladder within the original budget", () => {
    const orders = householdPurchaseOrders({
      accountId: "household",
      cash: 180,
      spendFraction: 1,
      products: [{ commodity: "vehicles", book: "world", maximumUnitPrice: 100, weight: 1 }],
      demandCurve: {},
      wholeUnits: true,
    });
    expect(orders.map((order) => [order.demandStep ?? 0, order.units])).toEqual([
      [0, 1],
      [1, 1],
      [3, 1],
    ]);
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
