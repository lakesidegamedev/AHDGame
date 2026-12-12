import { describe, expect, it } from "vitest";
import { CHAIN_BRAND_MAX_BONUS, CHAIN_FIXED_MAX_DISCOUNT, chainScaleEffect } from "./chainScale";

describe("chainScaleEffect", () => {
  it("is neutral for a single-state store and caps benefits for large national chains", () => {
    const single = chainScaleEffect(1);
    expect(single.fixedCostMultiplier).toBe(1);
    expect(single.brandServiceMultiplier).toBe(1);

    const five = chainScaleEffect(5);
    expect(five.fixedCostMultiplier).toBeCloseTo(0.9);
    expect(five.brandServiceMultiplier).toBeCloseTo(1.06);

    const national = chainScaleEffect(25);
    expect(national.fixedCostMultiplier).toBeCloseTo(1 - CHAIN_FIXED_MAX_DISCOUNT);
    expect(national.brandServiceMultiplier).toBeCloseTo(1 + CHAIN_BRAND_MAX_BONUS);
  });
});
