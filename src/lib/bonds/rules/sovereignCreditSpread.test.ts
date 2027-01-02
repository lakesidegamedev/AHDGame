import { describe, expect, it } from "vitest";
import { calculateSovereignCouponRate, sovereignCreditSpreadPp } from "./sovereignCreditSpread";

describe("sovereignCreditSpreadPp", () => {
  it("uses the existing rating schedule", () => {
    expect(["AAA", "AA", "A", "BBB", "BB", "B", "CCC"].map(sovereignCreditSpreadPp)).toEqual([
      0, 0.5, 1.5, 3, 5, 8, 12,
    ]);
  });

  it("keeps missing or invalid ratings at the legacy neutral spread", () => {
    expect(sovereignCreditSpreadPp(null)).toBe(0);
    expect(sovereignCreditSpreadPp(undefined)).toBe(0);
    expect(sovereignCreditSpreadPp("unknown")).toBe(0);
    expect(sovereignCreditSpreadPp(5)).toBe(0);
  });
});

describe("calculateSovereignCouponRate", () => {
  it("applies positive and negative law spreads clamped to one percentage point", () => {
    expect(
      calculateSovereignCouponRate({ primeRate: 5, termPremiumPp: 0.75, lawSpreadPp: 0.4 })
    ).toBe(6.15);
    expect(
      calculateSovereignCouponRate({ primeRate: 5, termPremiumPp: 0.75, lawSpreadPp: -0.4 })
    ).toBe(5.35);
    expect(
      calculateSovereignCouponRate({ primeRate: 5, termPremiumPp: 0.75, lawSpreadPp: 2.5 })
    ).toBe(6.75);
    expect(
      calculateSovereignCouponRate({ primeRate: 5, termPremiumPp: 0.75, lawSpreadPp: -2.5 })
    ).toBe(4.75);
  });

  it("floors coupons at 0.1 when a non-zero law spread pulls rates too low", () => {
    expect(
      calculateSovereignCouponRate({ primeRate: 0.2, termPremiumPp: 0, lawSpreadPp: -0.4 })
    ).toBe(0.1);
    expect(calculateSovereignCouponRate({ primeRate: 0, termPremiumPp: 0, lawSpreadPp: 0 })).toBe(
      0
    );
  });

  it("treats non-finite law spreads as neutral", () => {
    expect(
      calculateSovereignCouponRate({ primeRate: 4, termPremiumPp: 0.25, lawSpreadPp: Number.NaN })
    ).toBe(4.25);
  });
});
