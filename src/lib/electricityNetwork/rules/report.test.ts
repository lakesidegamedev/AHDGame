import { describe, expect, it } from "vitest";
import { rustBinaryFillViews } from "@/lib/market/producerMarket/producerQuotes";
import type { ProducerEconomyResult } from "@/lib/market/producerMarket/productionTypes";
import { unavailableElectricityReport } from "./report";
import type { ElectricityNetwork } from "./types";

describe("unavailable electricity report", () => {
  it("matches plain fills without materializing Rust fill proxies", () => {
    const orders = [
      { id: "energy:a", commodity: "energy" },
      { id: "other", commodity: "steel" },
      { id: "energy:b", commodity: "energy" },
    ];
    const plainFills = Array.from({ length: 129 }, (_, index) => ({
      orderId: orders[index % 3].id,
      kind: index % 4 === 0 ? ("internalTransfer" as const) : ("sale" as const),
      unitPrice: index + 0.5,
      units: index + 1,
    }));
    const fillsU32 = new Uint32Array(plainFills.length * 8);
    const fillsF64 = new Float64Array(plainFills.length * 3);
    for (let i = 0; i < plainFills.length; i++) {
      fillsU32[i * 8] = i % 3;
      fillsU32[i * 8 + 1] = plainFills[i].kind === "sale" ? 0 : 1;
      fillsF64[i * 3] = plainFills[i].unitPrice;
      fillsF64[i * 3 + 1] = plainFills[i].units;
    }
    const fills = new Proxy(new Array(plainFills.length), {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key))
          throw new Error("Rust fill was materialized");
        return Reflect.get(target, key, receiver);
      },
    });
    rustBinaryFillViews.set(fills, {
      fillsU32,
      fillsF64,
      books: [],
      states: [],
      supSetTable: [],
    });
    const network = {
      version: "test",
      year: 2027,
      mode: "shadow",
      notes: [],
      links: [],
    } as ElectricityNetwork;
    const actual = (rows: unknown[]) =>
      ({
        tradeReceipt: { orders, fills: rows },
        electricity: [],
      }) as unknown as ProducerEconomyResult;
    const expected = unavailableElectricityReport(network, actual(plainFills), "limit");
    expect(unavailableElectricityReport(network, actual(fills), "limit")).toEqual(expected);
    expect(Object.keys(fills)).toEqual([]);
  });
});
