import { describe, expect, it } from "vitest";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { formatUnitsPer100, strategyUnitMix } from "./strategyUnitMix";

const settings = {
  currentTurn: 1029,
  consumerShare: 1,
  rebalanceShare: 1,
  hardwareInputReliefStartTurn: 1,
};
const mix = () => strategyUnitMix("manufacturing", "autonomous_factory", "2027-default", settings);

describe("strategyUnitMix", () => {
  it("shows physical units, not money shares", () => {
    const money = getEffectiveStrategyRates(
      "manufacturing",
      "autonomous_factory",
      null,
      null,
      settings.currentTurn,
      "2027-default",
      1,
      { advertisingInput: true }
    );
    expect(mix().inputs.energy).toBeGreaterThan(0);
    expect(mix().inputs.energy).not.toBeCloseTo((money.demand.energy ?? 0) * 100, 0);
  });

  it("keeps every ingredient, including the cheap ones", () => {
    for (const commodity of ["iron", "oil", "chemicals", "freight", "advertising"] as const) {
      expect(mix().inputs[commodity]).toBeGreaterThan(0);
    }
  });

  it("lists no output for a store", () => {
    expect(strategyUnitMix("retail", "standard", "2027-default", settings).outputs).toEqual({});
  });

  it("never rounds a real ingredient down to nothing", () => {
    expect(formatUnitsPer100(0.04)).toBe("<0.1");
    expect(formatUnitsPer100(1.86)).toBe("1.9");
    expect(formatUnitsPer100(197.9)).toBe("198");
  });
});
