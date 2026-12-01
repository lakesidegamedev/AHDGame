import { describe, expect, it } from "vitest";
import {
  clampFundedPrice,
  driftFundedPrice,
  FUNDED_CALM_DRIFT_RATE,
  FUNDED_SHOCK_DRIFT_RATE,
  fundedDriftRate,
  fundedPriceCeiling,
} from "./fundedPriceClamp";
import { softCeiling } from "./rules/softCeiling";

const PACE = { maxMove: 0.02, maxMultiplier: 3 };

describe("clampFundedPrice", () => {
  it("limits a rise to the configured move from last turn", () => {
    expect(clampFundedPrice(150, 100, 100, PACE)).toBe(102);
  });

  it("limits a fall the same way", () => {
    expect(clampFundedPrice(50, 100, 100, PACE)).toBe(98);
  });

  it("leaves a price inside the band alone", () => {
    expect(clampFundedPrice(101, 100, 100, PACE)).toBe(101);
  });

  it("never publishes above the multiplier ceiling", () => {
    expect(clampFundedPrice(400, 299, 100, PACE)).toBe(300);
  });

  it("applies only the ceiling when there is no prior price", () => {
    expect(clampFundedPrice(900, undefined, 100, PACE)).toBe(300);
  });
});

describe("fundedPriceCeiling", () => {
  it("is the value the clamp pins a runaway price to, nominal index included", () => {
    const nominalBase = 100 * 1.199;
    const ceiling = fundedPriceCeiling(nominalBase, PACE);
    expect(ceiling).toBeCloseTo(359.7, 6);
    expect(clampFundedPrice(1e9, undefined, nominalBase, PACE)).toBe(
      Math.round(ceiling * 100) / 100
    );
  });

  it("falls back to the default multiplier when none is configured", () => {
    expect(fundedPriceCeiling(10)).toBe(100);
  });
});

describe("soft price ceiling (issue #5448)", () => {
  it("leaves prices below the knee untouched", () => {
    expect(softCeiling(150, 300)).toBe(150);
    expect(softCeiling(180, 300)).toBe(180);
  });

  it("keeps deeper shortages higher but never reaches the ceiling", () => {
    const a = softCeiling(250, 300);
    const b = softCeiling(400, 300);
    const c = softCeiling(1_000, 300);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(c).toBeLessThan(300);
  });

  it("stops two different shortages from publishing the same pinned price", () => {
    const pace = { maxMove: 1, maxMultiplier: 3, softCeiling: true };
    const short = clampFundedPrice(320, 290, 100, pace);
    const shorter = clampFundedPrice(600, 290, 100, pace);
    expect(short).toBeLessThan(300);
    expect(shorter).toBeLessThan(300);
    expect(shorter).toBeGreaterThan(short);
    // Hard ceiling: both pin to exactly 300.
    expect(clampFundedPrice(320, 290, 100, { ...pace, softCeiling: false })).toBe(300);
    expect(clampFundedPrice(600, 290, 100, { ...pace, softCeiling: false })).toBe(300);
  });
});

describe("soft ceiling order: soften the target, then pace (review of #5464)", () => {
  const pace = { maxMove: 0.02, maxMultiplier: 3, softCeiling: true };

  it("moves one realistic paced step toward the soft target, not below the floor of the step", () => {
    // Target 600 on a 300 ceiling softens to about 296.4; one 2% step from 300 allows 294 to 306.
    const next = clampFundedPrice(600, 300, 100, pace);
    expect(next).toBeCloseTo(softCeiling(600, 300), 1);
    expect(next).toBeGreaterThanOrEqual(294);
  });

  it("holds at the soft target over 60 turns with demand unchanged", () => {
    let price = 300;
    for (let turn = 0; turn < 60; turn++) price = clampFundedPrice(600, price, 100, pace);
    expect(price).toBeCloseTo(softCeiling(600, 300), 1);
  });
});

describe("soft ceiling switch-on step (#5452)", () => {
  it("brings a good pinned on the ceiling to about 85% of it within eight 2% turns", () => {
    const pace = { maxMove: 0.02, maxMultiplier: 3, softCeiling: true };
    let price = 300;
    for (let turn = 0; turn < 8; turn++) price = clampFundedPrice(300, price, 100, pace);
    expect(softCeiling(300, 300)).toBeCloseTo(255.85, 2);
    expect(price).toBeCloseTo(255.85, 1);
  });
});

describe("funded shock-responsive drift", () => {
  it("uses calm drift for small gaps (<= 5%) and shock drift for large gaps (>= 30%)", () => {
    expect(fundedDriftRate(100, 103)).toBeCloseTo(FUNDED_CALM_DRIFT_RATE, 9);
    expect(fundedDriftRate(100, 140)).toBeCloseTo(FUNDED_SHOCK_DRIFT_RATE, 9);
    expect(fundedDriftRate(100, 60)).toBeCloseTo(FUNDED_SHOCK_DRIFT_RATE, 9);
    const mid = fundedDriftRate(100, 117.5);
    expect(mid).toBeCloseTo((FUNDED_CALM_DRIFT_RATE + FUNDED_SHOCK_DRIFT_RATE) / 2, 6);
  });

  it("takes target directly when previous price is missing or non-positive", () => {
    expect(driftFundedPrice(undefined, 145)).toBe(145);
    expect(driftFundedPrice(0, 145)).toBe(145);
    expect(driftFundedPrice(100, 104)).toBeCloseTo(100.4, 2);
    expect(driftFundedPrice(100, 150)).toBeCloseTo(111, 2);
  });
});
