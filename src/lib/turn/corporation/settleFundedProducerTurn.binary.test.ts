import { describe, expect, it } from "vitest";
import {
  rustBinaryFillViews,
  type ProducerTradeReceipt,
} from "@/lib/market/producerMarket/producerQuotes";
import { backgroundSpendForReceipt } from "./settleFundedProducerTurn";
import { regionalGovernmentPurchases } from "@/lib/market/producerMarket/regionalGovernmentPurchases";
import {
  rustBinaryReceiptOrderIndices,
  summarizeBinaryReceiptFills,
  wideEconomyLaneShortage,
  wideEconomyFillBook,
} from "@/lib/market/producerMarket/wideEconomyRules";

describe("background receipt spending", () => {
  it("matches lazy fill accounting with the binary strides and order indexes", () => {
    const orders: ProducerTradeReceipt["orders"] = [
      {
        id: "a",
        accountId: "background-a",
        commodity: "coal",
        book: "world",
        units: 10,
        maximumUnitPrice: 10,
      },
      {
        id: "private",
        accountId: "private",
        commodity: "coal",
        book: "world",
        units: 10,
        maximumUnitPrice: 10,
      },
      {
        id: "b",
        accountId: "background-b",
        commodity: "coal",
        book: "world",
        units: 10,
        maximumUnitPrice: 10,
      },
    ];
    const fallbackFills = [
      { orderId: "a", kind: "sale", units: 2, unitPrice: 3 },
      { orderId: "private", kind: "sale", units: 10, unitPrice: 5 },
      { orderId: "b", kind: "internalTransfer", units: 1.5, unitPrice: 4 },
      { orderId: "a", kind: "sale", units: 0, unitPrice: 9 },
      { orderId: "b", kind: "sale", units: 2, unitPrice: 2 },
    ] as ProducerTradeReceipt["fills"];
    const binaryFills = new Proxy([] as ProducerTradeReceipt["fills"], {
      get(target, key, receiver) {
        if (key === "length") throw new Error("binary path read proxy length");
        if (typeof key === "string" && /^\d+$/.test(key))
          throw new Error("binary path materialized a fill");
        return Reflect.get(target, key, receiver);
      },
    });
    const fillsU32 = new Uint32Array(fallbackFills.length * 8);
    const fillsF64 = new Float64Array(fallbackFills.length * 3);
    const orderIndexes = [1, 2, 4, 1, 4];
    rustBinaryReceiptOrderIndices.set(binaryFills, Uint32Array.of(0xffffffff, 0, 1, 0xffffffff, 2));
    fallbackFills.forEach((fill, i) => {
      fillsU32[i * 8] = orderIndexes[i];
      fillsU32[i * 8 + 1] = fill.kind === "internalTransfer" ? 1 : 0;
      fillsF64[i * 3] = fill.unitPrice;
      fillsF64[i * 3 + 1] = fill.units;
      fillsF64[i * 3 + 2] = i + 10;
    });
    rustBinaryFillViews.set(binaryFills, {
      fillsU32,
      fillsF64,
      supSetTable: [],
      books: [],
      states: [],
    });
    const base = { turn: 1, offers: [], orders, tradeCount: 5 };
    const accounts = new Set(["background-a", "background-b"]);
    const fallback = backgroundSpendForReceipt({ ...base, fills: fallbackFills }, accounts);
    expect(fallback).toEqual(
      new Map([
        ["background-a", 6],
        ["background-b", 10],
      ])
    );
    expect(backgroundSpendForReceipt({ ...base, fills: binaryFills }, accounts)).toEqual(fallback);
  });
  it("collects healthcare purchases and seeded shortage with the same fill scan", () => {
    const order = {
      id: "health",
      accountId: JSON.stringify(["world", "publicBuyer"]),
      commodity: "healthcare_services",
      book: "state:region",
      units: 10,
      maximumUnitPrice: 3,
      fallbackOfferIds: ["wide-offer"],
    };
    const spillBook = wideEconomyFillBook(order.book);
    const source: ProducerTradeReceipt = {
      turn: 1,
      tradeCount: 1,
      orders: [order],
      offers: [
        {
          id: "wide-offer",
          accountId: "wide",
          book: spillBook,
          commodity: order.commodity,
          units: 2,
          unitPrice: 3,
        },
      ],
      fills: [{ orderId: order.id, units: 2, unitPrice: 3, kind: "sale", spillBook }],
    };
    const binary = { ...source, fills: [] as ProducerTradeReceipt["fills"] };
    rustBinaryFillViews.set(binary.fills, {
      fillsU32: Uint32Array.of(2, 0, 0, 0, 0, 0, 0, 0),
      fillsF64: Float64Array.of(3, 2, 0),
      books: [spillBook],
      supSetTable: [],
      states: [],
    });
    rustBinaryReceiptOrderIndices.set(binary.fills, Uint32Array.of(0xffffffff, 0xffffffff, 0));
    const accounts = new Set([order.accountId]);
    const input = {
      orders: source.orders,
      outcomes: [{ ...order, requestedUnits: 10, deliveredUnits: 2 }],
      isWideAccount: () => false,
      laneKey: (commodity: string, book: string) => `${commodity}|${book}`,
    };
    const summary = summarizeBinaryReceiptFills(binary, accounts, true)!;
    expect(summary.spent).toEqual(backgroundSpendForReceipt(source, accounts));
    expect(summary.government).toEqual(regionalGovernmentPurchases(source));
    expect(summary.government).toEqual({ byState: { region: 2 }, unlocated: 0 });
    expect(wideEconomyLaneShortage({ ...input, fills: binary.fills }, summary.seeded)).toEqual(
      wideEconomyLaneShortage({ ...input, fills: source.fills })
    );
  });
});
