import { describe, expect, it } from "vitest";
import { crossShareOrders } from "./shareOrderbookCross";

describe("crossShareOrders", () => {
  it("matches crossing bids and asks in price-time priority at maker price", () => {
    const fills = crossShareOrders([
      {
        id: "sell-older",
        type: "sell",
        characterId: "alice",
        pricePerShare: 100,
        sharesRemaining: 40,
        createdAtMs: 1000,
      },
      {
        id: "buy-newer",
        type: "buy",
        characterId: "bob",
        pricePerShare: 110,
        sharesRemaining: 60,
        createdAtMs: 2000,
      },
      {
        id: "sell-higher",
        type: "sell",
        characterId: "carol",
        pricePerShare: 108,
        sharesRemaining: 30,
        createdAtMs: 3000,
      },
    ]);

    expect(fills).toEqual([
      {
        buyOrderId: "buy-newer",
        sellOrderId: "sell-older",
        buyerCharacterId: "bob",
        sellerCharacterId: "alice",
        shares: 40,
        executionPrice: 100,
      },
      {
        buyOrderId: "buy-newer",
        sellOrderId: "sell-higher",
        buyerCharacterId: "bob",
        sellerCharacterId: "carol",
        shares: 20,
        executionPrice: 110,
      },
    ]);
  });

  it("never self-trades and respects live seller share availability", () => {
    const fills = crossShareOrders([
      {
        id: "self-sell",
        type: "sell",
        characterId: "alice",
        pricePerShare: 90,
        sharesRemaining: 50,
        createdAtMs: 1000,
      },
      {
        id: "other-sell",
        type: "sell",
        characterId: "carol",
        pricePerShare: 95,
        sharesRemaining: 50,
        availableShares: 15,
        createdAtMs: 1500,
      },
      {
        id: "alice-buy",
        type: "buy",
        characterId: "alice",
        pricePerShare: 100,
        sharesRemaining: 50,
        createdAtMs: 2000,
      },
    ]);

    expect(fills).toEqual([
      {
        buyOrderId: "alice-buy",
        sellOrderId: "other-sell",
        buyerCharacterId: "alice",
        sellerCharacterId: "carol",
        shares: 15,
        executionPrice: 95,
      },
    ]);
  });

  it("leaves non-crossing books untouched", () => {
    expect(
      crossShareOrders([
        {
          id: "b1",
          type: "buy",
          characterId: "bob",
          pricePerShare: 99,
          sharesRemaining: 10,
          createdAtMs: 1,
        },
        {
          id: "s1",
          type: "sell",
          characterId: "alice",
          pricePerShare: 100,
          sharesRemaining: 10,
          createdAtMs: 2,
        },
      ])
    ).toEqual([]);
  });
});
