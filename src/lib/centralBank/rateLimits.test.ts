import { describe, expect, it } from "vitest";
import { computeRateLimits, widenedCapSentence } from "./rateLimits";

describe("computeRateLimits", () => {
  it("uses the ordinary 0.75 hike cap near target", () => {
    const limits = computeRateLimits({ primeRate: 5, inflation: 6.9, target: 2 });
    expect(limits.widened).toBe(false);
    expect(limits.maxHike).toBe(0.75);
    expect(limits.maxCut).toBe(1.75);
    expect(limits.ceiling).toBe(5.75);
    expect(limits.floor).toBe(3.25);
    expect(limits.hikeSteps).toEqual([]);
    expect(widenedCapSentence(limits)).toBeNull();
  });

  it("widens to 3 points at exactly 5pp over target and offers steps up to the cap", () => {
    const limits = computeRateLimits({ primeRate: 5, inflation: 7, target: 2 });
    expect(limits.widened).toBe(true);
    expect(limits.maxHike).toBe(3);
    expect(limits.ceiling).toBe(8);
    expect(limits.hikeSteps).toEqual([0.75, 1.5, 2.25, 3]);
    expect(limits.floor).toBe(3.25);
  });

  it("explains the widened crisis cap and shortened cooldown in plain text naming inflation and target", () => {
    const sentence = widenedCapSentence(
      computeRateLimits({ primeRate: 5, inflation: 16, target: 2 })
    );
    expect(sentence).toContain("16.0%");
    expect(sentence).toContain("2.0%");
    expect(sentence).toContain("6.00");
    expect(sentence).toContain("3 turns");
    expect(sentence).not.toMatch(new RegExp("[\u2013\u2014]"));
  });

  it("allows emergency hikes above 25% and clips at the 100% policy-rate ceiling", () => {
    const aboveOldWall = computeRateLimits({ primeRate: 24, inflation: 40, target: 2 });
    expect(aboveOldWall.maxHike).toBe(12);
    expect(aboveOldWall.ceiling).toBe(36);
    expect(aboveOldWall.cooldownTurns).toBe(2);
    expect(aboveOldWall.hikeSteps).toEqual([0.75, 1.5, 3, 6, 9, 12]);

    const atCeiling = computeRateLimits({ primeRate: 99, inflation: 40, target: 2 });
    expect(atCeiling.ceiling).toBe(100);
    expect(atCeiling.hikeSteps).toEqual([0.75, 1]);
  });

  it("measures from the grid-snapped stored rate, like the server", () => {
    const limits = computeRateLimits({ primeRate: 4.13, inflation: 10, target: 2 });
    expect(limits.ceiling).toBe(7.25);
  });

  it("falls back to the ordinary cap with no inflation data", () => {
    expect(computeRateLimits({ primeRate: 5 }).widened).toBe(false);
    expect(computeRateLimits({ primeRate: 5, inflation: null, target: 2 }).maxHike).toBe(0.75);
  });

  it("keeps actual CPI in limits.inflation while widening from unanchored expectedInflation", () => {
    const limits = computeRateLimits({
      primeRate: 5,
      inflation: 4.5,
      expectedInflation: 16.0,
      target: 2,
    });
    expect(limits.widened).toBe(true);
    expect(limits.maxHike).toBe(6);
    expect(limits.cooldownTurns).toBe(3);
    expect(limits.inflation).toBe(4.5);
    expect(limits.expectedInflation).toBe(16.0);
    expect(widenedCapSentence(limits)).toBe(
      "Inflation is 4.5% (expected 16.0%) against a 2.0% target, so this turn you may raise the rate by up to 6.00 points in one move instead of 0.75. Cooldown is shortened to 3 turns."
    );
  });

  it("uses the shared 50/50 blend when inflation and expectedInflation straddle target", () => {
    // Inflation 1.0% vs target 2.0% with expectations at 15.0% -> effective signal 8.0% (+6.0pp gap -> +3pp tier).
    const limits = computeRateLimits({
      primeRate: 5,
      inflation: 1.0,
      expectedInflation: 15.0,
      target: 2,
    });
    expect(limits.widened).toBe(true);
    expect(limits.maxHike).toBe(3);
    expect(limits.inflation).toBe(1.0);
    expect(limits.expectedInflation).toBe(15.0);
  });
});
