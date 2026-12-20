import { describe, it, expect } from "vitest";
import type { CommodityType } from "@/lib/constants/commodities";
import { computeInputsCost } from "./physicalPnl";
import { PRICE_REALIZATION_MAX } from "@/lib/market/priceRealization";

const basePrices: Record<CommodityType, number> = {
  coal: 100,
} as Record<CommodityType, number>;

function baseArgs() {
  return {
    nominalDailyRevenue: 1000,
    rates: { coal: 0.2 } as Partial<Record<CommodityType, number>>,
    basePrices,
    priceRatios: new Map<CommodityType, number>(),
    utilization: 1,
    inputMultiplier: 1,
    turnsPerDay: 4,
  };
}

describe("computeInputsCost — money wiring statePremiums", () => {
  it("absent statePremiums leaves output unchanged", () => {
    const withoutArg = computeInputsCost(baseArgs());
    const { statePremiums: _unused, ...rest } = { ...baseArgs(), statePremiums: undefined };
    const explicitlyUndefined = computeInputsCost(rest);
    expect(explicitlyUndefined).toEqual(withoutArg);
    expect(withoutArg.lines).toHaveLength(1);
    // units = (1000 * 0.2 / 100 / 4) * 1 * 1 = 0.5; unitPrice = 100 (ratio absent -> 1); cost = 50.
    expect(withoutArg.lines[0].units).toBeCloseTo(0.5);
    expect(withoutArg.lines[0].unitPrice).toBeCloseTo(100);
    expect(withoutArg.lines[0].cost).toBeCloseTo(50);
    expect(withoutArg.total).toBeCloseTo(50);
  });

  it("empty statePremiums map leaves output unchanged", () => {
    const base = computeInputsCost(baseArgs());
    const withEmpty = computeInputsCost({ ...baseArgs(), statePremiums: new Map() });
    expect(withEmpty).toEqual(base);
  });

  it("a premium adds premium * units to the line cost", () => {
    const premium = 10;
    const withPremium = computeInputsCost({
      ...baseArgs(),
      statePremiums: new Map<CommodityType, number>([["coal", premium]]),
    });
    // units unchanged at 0.5; unitPrice = 100 + 10 = 110; cost = 55.
    expect(withPremium.lines[0].units).toBeCloseTo(0.5);
    expect(withPremium.lines[0].unitPrice).toBeCloseTo(110);
    expect(withPremium.lines[0].cost).toBeCloseTo(55);
    expect(withPremium.total).toBeCloseTo(55);
    // Delta over the no-premium case is exactly premium * units.
    const base = computeInputsCost(baseArgs());
    expect(withPremium.total - base.total).toBeCloseTo(premium * 0.5);
  });

  it("ignores a premium for a commodity not in rates", () => {
    const withUnrelatedPremium = computeInputsCost({
      ...baseArgs(),
      statePremiums: new Map<CommodityType, number>([["oil" as CommodityType, 99]]),
    });
    const base = computeInputsCost(baseArgs());
    expect(withUnrelatedPremium).toEqual(base);
  });
});

describe("computeInputsCost — buy-sell realization symmetry", () => {
  it("prices a shortage input through priceRealizationFactor, not the raw ratio", () => {
    // A deep shortage (ratio 9) must bill at the same clamp(sqrt(ratio), 0.7,
    // MAX) the revenue side realizes at, i.e. the cap, never the raw 9.
    const shocked = computeInputsCost({
      ...baseArgs(),
      priceRatios: new Map<CommodityType, number>([["coal", 9]]),
    });
    expect(shocked.lines[0].unitPrice).toBeCloseTo(100 * PRICE_REALIZATION_MAX);
    expect(shocked.total).toBeCloseTo(computeInputsCost(baseArgs()).total * PRICE_REALIZATION_MAX);
  });

  it("floors a deep-glut input at the same 0.25 the revenue side floors at", () => {
    const glutted = computeInputsCost({
      ...baseArgs(),
      priceRatios: new Map<CommodityType, number>([["coal", 0.2]]),
    });
    expect(glutted.lines[0].unitPrice).toBeCloseTo(100 * 0.25);
  });

  it("passes an in-band ratio through linearly", () => {
    const shocked = computeInputsCost({
      ...baseArgs(),
      priceRatios: new Map<CommodityType, number>([["coal", 1.44]]),
    });
    expect(shocked.lines[0].unitPrice).toBeCloseTo(100 * 1.44);
  });
});

describe("physical input utilization ceiling", () => {
  it.each([
    [undefined, 1.2, 0.5],
    [1.3, 1.2, 0.6],
    [1.3, 1.5, 0.65],
    [1.3, 0.6, 0.3],
    [1.3, -1, 0],
    [Number.NaN, 1.2, 0.5],
    [Number.POSITIVE_INFINITY, 1.2, 0.5],
  ])(
    "ceiling %s and utilization %s bill %s units",
    (productivityMultiplier, utilization, units) => {
      const result = computeInputsCost({ ...baseArgs(), productivityMultiplier, utilization });
      expect(result.lines.reduce((sum, line) => sum + line.units, 0)).toBeCloseTo(units, 10);
    }
  );

  it("a mothballed productive plant still buys nothing", () => {
    expect(
      computeInputsCost({
        ...baseArgs(),
        productivityMultiplier: 1.3,
        utilization: 1.3,
        mothballed: true,
      })
    ).toEqual({ total: 0, lines: [] });
  });
});
