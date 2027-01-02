import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOLERANCE,
  estimatePricing,
  estimateProduction,
  FLOOR_CHOICES,
  holdTurnsFor,
  INPUT_BUYING_STEPS,
  MARKET_TARGET_STOPS,
  nearestStop,
  OUTPUT_STOPS,
  postedPriceRatio,
  settingFor,
  TOLERANCE_IDS,
  TOLERANCE_STEPS,
  toleranceFactor,
  toleranceOf,
  trackPosition,
  WAGE_STOPS,
  withSetting,
  type ControlPanelGood,
  type PricingSetting,
  type Scoped,
} from "./controlPanel";
import { PRICING_POSTURE_MAX, PRICING_POSTURE_MIN } from "@/lib/market/sellerPricing/rules";
import { WAGE_LEVEL_MAX, WAGE_LEVEL_MIN } from "@/lib/labour/laborCost";

const good: ControlPanelGood = {
  commodity: "steel",
  label: "Steel",
  marketUnitPrice: 100,
  paidUnitPrice: 100,
  unitCost: 70,
  offeredUnits: 1000,
  soldUnits: 800,
  bookDemandRatio: 0.9,
  stockUnits: 3200,
  madeUnits: 800,
  usualPricePct: 0,
  main: true,
  sites: 2,
  inputCost: 40_000,
  outputValue: 80_000,
  ownSupplyValue: 0,
};
const market: PricingSetting = {
  target: 0,
  floor: null,
  tolerance: DEFAULT_TOLERANCE,
  inputs: "normal",
};
const everywhere = <T>(company: T): Scoped<T> => ({ company, byGood: {} });

describe("slider stops", () => {
  it("reach exactly the limits the server accepts", () => {
    expect(MARKET_TARGET_STOPS[0]).toBe(PRICING_POSTURE_MAX * 100);
    expect(MARKET_TARGET_STOPS.at(-1)).toBe(PRICING_POSTURE_MIN * 100);
    expect(WAGE_STOPS[0]).toBe(WAGE_LEVEL_MIN * 100);
    expect(WAGE_STOPS.at(-1)).toBe(WAGE_LEVEL_MAX * 100);
  });

  it("keep the neutral setting in the middle of the track", () => {
    expect(trackPosition(MARKET_TARGET_STOPS, 0)).toBe(0.5);
    expect(trackPosition(WAGE_STOPS, 100)).toBe(0.5);
    expect(trackPosition(OUTPUT_STOPS, 0)).toBe(0.5);
  });

  it("place values between stops and drop values off the track", () => {
    const between = trackPosition([10, 0, -10], 5);
    expect(between).toBe(0.25);
    expect(trackPosition([10, 0, -10], 11)).toBeNull();
    expect(MARKET_TARGET_STOPS[nearestStop(MARKET_TARGET_STOPS, 17)]).toBe(15);
  });
});

describe("tolerance", () => {
  it("cuts the price no less at each step toward selling", () => {
    for (const cover of [0, 0.5, 2, 8, 40]) {
      const factors = TOLERANCE_STEPS.map((step) => toleranceFactor(step.id, cover));
      expect([...factors].sort((a, b) => b - a)).toEqual(factors);
    }
  });

  it("never cuts on the first step, and never cuts without stock", () => {
    expect(toleranceFactor("never", 500)).toBe(1);
    expect(TOLERANCE_STEPS.every((step) => toleranceFactor(step.id, 0) === 1)).toBe(true);
  });

  it("reads back every step it stores", () => {
    for (const id of TOLERANCE_IDS) expect(toleranceOf(holdTurnsFor(id))).toBe(id);
    expect(holdTurnsFor(DEFAULT_TOLERANCE)).toBeUndefined();
  });

  it("stops cutting at the lowest price the owner accepts", () => {
    expect(postedPriceRatio(good, { ...market, tolerance: "clear" })).toBeCloseTo(0.6);
    expect(postedPriceRatio(good, { ...market, floor: 20, tolerance: "clear" })).toBeCloseTo(0.84);
  });
});

describe("named choices", () => {
  it("offer no lowest price first, then rise from cost", () => {
    expect(FLOOR_CHOICES[0]).toBeNull();
    expect(FLOOR_CHOICES[1]).toBe(0);
  });

  it("keep normal input buying in the middle", () => {
    expect(INPUT_BUYING_STEPS[2].id).toBe("normal");
  });
});

describe("settings by good", () => {
  it("follows the company until the good has its own, and can go back", () => {
    const own = { ...market, target: 10 };
    const scoped = withSetting(everywhere(market), "steel", own);
    expect(settingFor(scoped, "steel")).toBe(own);
    expect(settingFor(scoped, "coal")).toBe(market);
    expect(settingFor(withSetting(scoped, "steel", null), "steel")).toBe(market);
  });
});

describe("estimates", () => {
  it("show last turn's real result while nothing has changed", () => {
    const result = estimatePricing([good], everywhere(market), everywhere(market));
    expect(result).toEqual({
      soldPct: 80,
      soldPctChange: 0,
      profit: 800 * 100 - 800 * 70,
      profitChange: 0,
    });
  });

  it("sells more at a lower price and less at a higher one", () => {
    const from = everywhere<PricingSetting>({ ...market, tolerance: "never" });
    const at = (target: number) =>
      estimatePricing([good], from, everywhere({ ...from.company, target }))!.soldPct;
    expect(at(-10)).toBeGreaterThan(at(0));
    expect(at(20)).toBeLessThan(at(0));
  });

  it("has nothing to say when nothing was offered", () => {
    const idle = { ...good, offeredUnits: 0, soldUnits: 0 };
    expect(estimatePricing([idle], everywhere(market), everywhere(market))).toBeNull();
  });

  it("scales output by the policy and the plants running", () => {
    const from = everywhere({ output: 0, plantsRunning: 100 });
    const half = estimateProduction([good], from, everywhere({ output: 0, plantsRunning: 50 }));
    expect(half.units).toBe(400);
    const flatOut = estimateProduction(
      [good],
      from,
      everywhere({ output: 25, plantsRunning: 100 })
    );
    expect(flatOut.units).toBe(1000);
    expect(flatOut.turnsToReach).toBe(5);
    expect(flatOut.inputsPerUnitPct).toBeCloseTo(-4);
  });
});
