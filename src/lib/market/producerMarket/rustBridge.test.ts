import { describe, expect, it } from "vitest";
import { types } from "node:util";
import { feasibleProduction } from "./productionFeasibilityRules";
import { settleProducerMarket } from "./rules";
import { forEachProducerTradeFlowIndexed } from "./producerQuotes";
import {
  diffProducerMarketResults,
  runRustFeasibleProduction,
  runRustFeasibleProductionSparse,
  runRustSettleProducerMarket,
  rustProducerMarketMode,
} from "./rustBridge";

describe("rustBridge (AHD_RUST_PRODUCER_MARKET)", () => {
  it("materializes large binary fill arrays only when indexed", () => {
    const make = (count: number) =>
      runRustSettleProducerMarket({
        turn: 1,
        accounts: [
          { id: "seller", cash: 0 },
          { id: "buyer", cash: count },
        ],
        offers: [
          {
            id: "offer",
            accountId: "seller",
            commodity: "food",
            book: "world",
            units: count,
            unitPrice: 1,
          },
        ],
        orders: Array.from({ length: count }, (_, index) => ({
          id: `order:${index}`,
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 1,
          maximumUnitPrice: 1,
        })),
      })!.tradeReceipt.fills;
    const small = make(128);
    const large = make(129);
    expect(types.isProxy(small)).toBe(false);
    expect(types.isProxy(large)).toBe(true);
    expect(Object.keys(large)).toEqual([]);
    let trades = 0;
    forEachProducerTradeFlowIndexed(
      {
        turn: 1,
        offers: [
          {
            id: "offer",
            accountId: "seller",
            commodity: "food",
            book: "world",
            units: 129,
            unitPrice: 1,
          },
        ],
        orders: Array.from({ length: 129 }, (_, index) => ({
          id: `order:${index}`,
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 1,
          maximumUnitPrice: 1,
        })),
        fills: large,
        tradeCount: 129,
      },
      () => {
        trades++;
      }
    );
    expect(trades).toBe(129);
    expect(Object.keys(large)).toEqual([]);
    expect(large[0]).toEqual(small[0]);
    expect(Object.keys(large)).toEqual(["0"]);
    expect(large.map((fill) => fill.orderId)).toHaveLength(129);
    expect([...large]).toHaveLength(129);
  });
  it("defaults to on and parses off/shadow/on", () => {
    const prev = process.env.AHD_RUST_PRODUCER_MARKET;
    try {
      delete process.env.AHD_RUST_PRODUCER_MARKET;
      expect(rustProducerMarketMode()).toBe("on");
      process.env.AHD_RUST_PRODUCER_MARKET = "off";
      expect(rustProducerMarketMode()).toBe("off");
      process.env.AHD_RUST_PRODUCER_MARKET = "shadow";
      expect(rustProducerMarketMode()).toBe("shadow");
      process.env.AHD_RUST_PRODUCER_MARKET = "on";
      expect(rustProducerMarketMode()).toBe("on");
    } finally {
      if (prev === undefined) delete process.env.AHD_RUST_PRODUCER_MARKET;
      else process.env.AHD_RUST_PRODUCER_MARKET = prev;
    }
  });

  it("matches feasibleProduction in Rust/WASM", () => {
    const input = {
      activities: [
        { id: "p1", value: 10 },
        { id: "p2", value: 15 },
        { id: "p3", value: 8 },
      ],
      constraints: [
        { available: 12, coefficients: [6, 8, 4] },
        { available: 10, coefficients: [3, 6, 5] },
      ],
    };
    const ts = feasibleProduction(input);
    const rust = runRustFeasibleProduction(input);
    expect(rust).not.toBeNull();
    expect(
      runRustFeasibleProductionSparse({
        colPtr: Uint32Array.of(0, 2, 4, 6),
        rowIdx: Uint32Array.of(0, 1, 0, 1, 0, 1),
        vals: Float64Array.of(6, 3, 8, 6, 4, 5),
        available: Float64Array.of(12, 10),
        values: Float64Array.of(10, 15, 8),
      })
    ).toEqual(rust);
    expect(rust!.values.length).toBe(ts.length);
    for (let i = 0; i < ts.length; i++) {
      expect(rust!.values[i]).toBeCloseTo(ts[i], 9);
    }
  });

  it("matches the JSON solver above the former dense bridge limit", () => {
    const n = 500;
    const m = 401;
    const input = {
      activities: Array.from({ length: n }, (_, j) => ({ id: `site:${j}`, value: 0 })),
      constraints: Array.from({ length: m }, (_, i) => ({
        available: 1,
        coefficients: Array.from({ length: n }, (_, j) => (j === i ? 1 : 0)),
      })),
    };
    const binary = runRustFeasibleProductionSparse({
      colPtr: Uint32Array.from({ length: n + 1 }, (_, j) => Math.min(j, m)),
      rowIdx: Uint32Array.from({ length: m }, (_, i) => i),
      vals: new Float64Array(m).fill(1),
      available: new Float64Array(m).fill(1),
      values: new Float64Array(n),
    });
    expect(binary).toEqual(runRustFeasibleProduction(input));
    expect(feasibleProduction(input)).toEqual(binary?.values);
  });

  it("matches settleProducerMarket in Rust/WASM on pooled and fair-share clearing", () => {
    const input = {
      turn: 10,
      accounts: [
        { id: "s1", cash: 0 },
        { id: "s2", cash: 0 },
        { id: "b1", cash: 100 },
        { id: "b2", cash: 100 },
      ],
      offers: [
        {
          id: "o1",
          accountId: "s1",
          commodity: "steel",
          book: "global",
          units: 6,
          unitPrice: 10,
          countryId: "US",
        },
        {
          id: "o2",
          accountId: "s2",
          commodity: "steel",
          book: "global",
          units: 4,
          unitPrice: 10,
          countryId: "DE",
        },
      ],
      orders: [
        {
          id: "r1",
          accountId: "b1",
          commodity: "steel",
          book: "global",
          units: 8,
          maximumUnitPrice: 15,
          fairShare: true,
          countryId: "FR",
        },
        {
          id: "r2",
          accountId: "b2",
          commodity: "steel",
          book: "global",
          units: 8,
          maximumUnitPrice: 15,
          fairShare: true,
          countryId: "UK",
        },
      ],
      trackCountryBooks: true,
    };
    const ts = settleProducerMarket(input);
    const rust = runRustSettleProducerMarket(input);
    expect(rust).not.toBeNull();
    expect(diffProducerMarketResults(ts, rust!)).toEqual([]);
  });

  it("clears credit between settlements that reuse the binary buffers", () => {
    const input = {
      turn: 10,
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 0 },
      ],
      offers: [
        {
          id: "offer",
          accountId: "seller",
          commodity: "steel",
          book: "global",
          units: 1,
          unitPrice: 10,
        },
      ],
      orders: [
        {
          id: "order",
          accountId: "buyer",
          commodity: "steel",
          book: "global",
          units: 1,
          maximumUnitPrice: 10,
        },
      ],
    };
    const credited = runRustSettleProducerMarket({ ...input, credit: { buyer: 10 } });
    const cashOnly = runRustSettleProducerMarket(input);
    expect(credited?.orders[0].deliveredUnits).toBe(1);
    expect(cashOnly?.orders[0].deliveredUnits).toBe(0);
  });
});
