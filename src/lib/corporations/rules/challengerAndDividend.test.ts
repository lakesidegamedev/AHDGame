import { describe, expect, it } from "vitest";
import { challengerBuildDiscountMultiplier, computeBuildCost } from "./capacityEconomy";
import { intercorporateDividendTaxableFraction } from "./intercorporateDividendTax";

describe("challengerBuildDiscountMultiplier", () => {
  it("gives 20% discount when leader holds 60-74% and 35% when leader holds >=75%", () => {
    expect(
      challengerBuildDiscountMultiplier({
        localSharePercent: 0,
        nationalSharePercent: 2,
        leaderLocalSharePercent: 65,
      })
    ).toBe(0.8);
    expect(
      challengerBuildDiscountMultiplier({
        localSharePercent: 5,
        nationalSharePercent: 10,
        leaderLocalSharePercent: 85,
      })
    ).toBe(0.65);
  });

  it("gives no discount when market is not dominated or builder is already large", () => {
    expect(
      challengerBuildDiscountMultiplier({
        localSharePercent: 0,
        nationalSharePercent: 0,
        leaderLocalSharePercent: 55,
      })
    ).toBe(1);
    expect(
      challengerBuildDiscountMultiplier({
        localSharePercent: 20,
        nationalSharePercent: 5,
        leaderLocalSharePercent: 80,
      })
    ).toBe(1);
    expect(
      challengerBuildDiscountMultiplier({
        localSharePercent: 2,
        nationalSharePercent: 30,
        leaderLocalSharePercent: 80,
      })
    ).toBe(1);
  });

  it("reduces totalAnchor in computeBuildCost when leaderLocalSharePercent >= 60", () => {
    const base = computeBuildCost({
      sectorType: "retail",
      units: 10,
      strategyId: null,
      year: 2039,
      eraUnitScale: 1,
      marketSharePercent: 0,
      nationalMarketSharePercent: 1,
    });
    const discounted = computeBuildCost({
      sectorType: "retail",
      units: 10,
      strategyId: null,
      year: 2039,
      eraUnitScale: 1,
      marketSharePercent: 0,
      nationalMarketSharePercent: 1,
      leaderLocalSharePercent: 85,
    });
    expect(discounted.challengerDiscountMultiplier).toBe(0.65);
    expect(discounted.totalAnchor).toBeCloseTo(base.totalAnchor * 0.65, 4);
  });
});

describe("intercorporateDividendTaxableFraction", () => {
  it("exempts >=80% consolidated subsidiaries, taxes 20-79.9% pyramids at 75%, and keeps <20% at 50%", () => {
    expect(intercorporateDividendTaxableFraction(5)).toBe(0.5);
    expect(intercorporateDividendTaxableFraction(19.9)).toBe(0.5);
    expect(intercorporateDividendTaxableFraction(20)).toBe(0.75);
    expect(intercorporateDividendTaxableFraction(39.6)).toBe(0.75);
    expect(intercorporateDividendTaxableFraction(79.9)).toBe(0.75);
    expect(intercorporateDividendTaxableFraction(80)).toBe(0);
    expect(intercorporateDividendTaxableFraction(100)).toBe(0);
  });
});
