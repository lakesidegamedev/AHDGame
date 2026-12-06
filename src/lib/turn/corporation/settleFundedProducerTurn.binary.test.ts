import { describe, expect, it } from "vitest";
import {
  rustBinaryFillViews,
  type ProducerTradeReceipt,
} from "@/lib/market/producerMarket/producerQuotes";
import { backgroundSpendForReceipt } from "./settleFundedProducerTurn";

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
        if (key === "length") return fallbackFills.length;
        if (typeof key === "string" && /^\d+$/.test(key))
          throw new Error("binary path materialized a fill");
        return Reflect.get(target, key, receiver);
      },
    });
    const fillsU32 = new Uint32Array(fallbackFills.length * 8);
    const fillsF64 = new Float64Array(fallbackFills.length * 3);
    const orderIndexes = [0, 1, 2, 0, 2];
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
});
