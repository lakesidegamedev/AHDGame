import { describe, expect, it } from "vitest";
import {
  driftFundedPrice,
  FUNDED_CALM_DRIFT_RATE,
  FUNDED_NATIONAL_CALM_DRIFT_RATE,
  FUNDED_NATIONAL_SHOCK_DRIFT_RATE,
  FUNDED_SHOCK_DRIFT_RATE,
  fundedDriftRate,
} from "./fundedPriceDrift";

describe("funded shock-responsive drift rules", () => {
  it("uses calm drift for small gaps (<= 5%) and shock drift for large gaps (>= 30%)", () => {
    expect(fundedDriftRate(100, 103)).toBeCloseTo(FUNDED_CALM_DRIFT_RATE, 9);
    expect(fundedDriftRate(100, 140)).toBeCloseTo(FUNDED_SHOCK_DRIFT_RATE, 9);
    expect(fundedDriftRate(100, 60)).toBeCloseTo(FUNDED_SHOCK_DRIFT_RATE, 9);
    const mid = fundedDriftRate(100, 117.5);
    expect(mid).toBeCloseTo((FUNDED_CALM_DRIFT_RATE + FUNDED_SHOCK_DRIFT_RATE) / 2, 6);
  });

  it("supports separate national calm/shock rates", () => {
    expect(
      fundedDriftRate(100, 102, FUNDED_NATIONAL_CALM_DRIFT_RATE, FUNDED_NATIONAL_SHOCK_DRIFT_RATE)
    ).toBeCloseTo(FUNDED_NATIONAL_CALM_DRIFT_RATE, 9);
    expect(
      fundedDriftRate(100, 150, FUNDED_NATIONAL_CALM_DRIFT_RATE, FUNDED_NATIONAL_SHOCK_DRIFT_RATE)
    ).toBeCloseTo(FUNDED_NATIONAL_SHOCK_DRIFT_RATE, 9);
  });

  it("takes target directly when previous price is missing or non-positive", () => {
    expect(driftFundedPrice(undefined, 145)).toBe(145);
    expect(driftFundedPrice(0, 145)).toBe(145);
    expect(driftFundedPrice(100, 104)).toBeCloseTo(100 + 4 * FUNDED_CALM_DRIFT_RATE, 2);
    expect(driftFundedPrice(100, 150)).toBeCloseTo(100 + 50 * FUNDED_SHOCK_DRIFT_RATE, 2);
  });
});
