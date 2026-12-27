import { describe, expect, it } from "vitest";
import {
  resolveFundedCountryWorldAnchor,
  shouldUseTradedWorldPrice,
  tradeInclusiveCountryBook,
} from "./fundedCountryPricing";
import type { ReachableBookEntry } from "@/lib/trade/reachableBook";

function book(overrides: Partial<ReachableBookEntry> = {}): ReachableBookEntry {
  return {
    supply: 0,
    demand: 0,
    domesticDemand: 0,
    imports: 0,
    exports: 0,
    blockedSupply: 0,
    untradedSupply: 0,
    unmetForeignDemand: 0,
    ...overrides,
  };
}

describe("tradeInclusiveCountryBook", () => {
  it("counts imports in supply and exports in demand so open importers read balanced instead of infinite shortage", () => {
    const frSteel = tradeInclusiveCountryBook(
      book({
        supply: 5_744.24,
        domesticDemand: 334_667.24,
        imports: 318_080.54,
        demand: 16_586.7,
      })
    );
    expect(frSteel.supply).toBeCloseTo(323_824.78, 2);
    expect(frSteel.demand).toBeCloseTo(334_667.24, 2);
    expect(frSteel.demand / frSteel.supply).toBeLessThan(1.04);

    const deConsumer = tradeInclusiveCountryBook(
      book({
        supply: 0,
        domesticDemand: 3_086_005.94,
        imports: 3_080_000,
        demand: 6_005.94,
      })
    );
    expect(deConsumer.supply).toBeCloseTo(3_080_000, 2);
    expect(deConsumer.demand).toBeCloseTo(3_086_005.94, 2);
  });

  it("reduces to exact domestic supply and demand for embargoed countries and local services", () => {
    const embargoed = tradeInclusiveCountryBook(
      book({ supply: 20_000, domesticDemand: 100_000, demand: 100_000, imports: 0, exports: 0 })
    );
    expect(embargoed).toEqual({ supply: 20_000, demand: 100_000 });
  });

  it("includes exports on the demand side for net exporters", () => {
    const usPharma = tradeInclusiveCountryBook(
      book({
        supply: 301_641_149.64,
        domesticDemand: 394_887_591.78,
        imports: 622_044.12,
        exports: 4_884_825.94,
      })
    );
    expect(usPharma.supply).toBeCloseTo(302_263_193.76, 2);
    expect(usPharma.demand).toBeCloseTo(399_772_417.72, 2);
  });
});

describe("shouldUseTradedWorldPrice", () => {
  it("rejects stale low clearing asks during an active global shortage", () => {
    expect(
      shouldUseTradedWorldPrice({
        tradedWorldPrice: 524.31,
        globalSupply: 302_324_947,
        globalDemand: 402_778_595,
        fallbackGlobalPrice: 1_080,
      })
    ).toBe(false);
  });

  it("accepts traded clearing asks during a shortage when clearing is at or above fallback", () => {
    expect(
      shouldUseTradedWorldPrice({
        tradedWorldPrice: 1_400,
        globalSupply: 302_324_947,
        globalDemand: 402_778_595,
        fallbackGlobalPrice: 1_080,
      })
    ).toBe(true);
  });

  it("rejects stale low clearing asks during even a mild global shortage (0-5%)", () => {
    expect(
      shouldUseTradedWorldPrice({
        tradedWorldPrice: 694.65,
        globalSupply: 1_039_371_684,
        globalDemand: 1_057_812_520,
        fallbackGlobalPrice: 809.89,
      })
    ).toBe(false);
  });

  it("rejects stale high clearing asks during an active global surplus", () => {
    expect(
      shouldUseTradedWorldPrice({
        tradedWorldPrice: 14_168.12,
        globalSupply: 36_980_235,
        globalDemand: 26_955_707,
        fallbackGlobalPrice: 13_611,
      })
    ).toBe(false);
  });

  it("accepts traded clearing asks in balanced or surplus markets to unwind stale high caps", () => {
    expect(
      shouldUseTradedWorldPrice({
        tradedWorldPrice: 375.33,
        globalSupply: 1_458_095_294,
        globalDemand: 699_847_772,
        fallbackGlobalPrice: 2_562.85,
      })
    ).toBe(true);
    expect(
      shouldUseTradedWorldPrice({
        tradedWorldPrice: 180,
        globalSupply: 1_000,
        globalDemand: 1_000,
        fallbackGlobalPrice: 500,
      })
    ).toBe(true);
  });
});

describe("resolveFundedCountryWorldAnchor", () => {
  it("anchors an unblocked open importer directly to the world clearing price", () => {
    const res = resolveFundedCountryWorldAnchor({
      worldAnchorPrice: 375.33,
      localMarketPrice: 7_812.66,
      book: { blockedSupply: 0 },
      globalSupply: 1_458_095_294,
    });
    expect(res.worldAccess).toBe(1);
    expect(res.targetPrice).toBeCloseTo(375.33, 6);
  });

  it("preserves full isolated domestic scarcity for a completely embargoed country", () => {
    const res = resolveFundedCountryWorldAnchor({
      worldAnchorPrice: 375.33,
      localMarketPrice: 6_000,
      book: { blockedSupply: 1_000_000 },
      globalSupply: 1_000_000,
    });
    expect(res.worldAccess).toBe(0);
    expect(res.targetPrice).toBeCloseTo(6_000, 6);
  });

  it("blends smoothly under a partial embargo", () => {
    const res = resolveFundedCountryWorldAnchor({
      worldAnchorPrice: 400,
      localMarketPrice: 2_400,
      book: { blockedSupply: 600 },
      globalSupply: 1_000,
    });
    expect(res.worldAccess).toBeCloseTo(0.4, 6);
    expect(res.targetPrice).toBeCloseTo(0.4 * 400 + 0.6 * 2_400, 6);
  });
});
