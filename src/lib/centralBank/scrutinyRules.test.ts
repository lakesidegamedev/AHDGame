import { describe, expect, it } from "vitest";
import { getInflationTarget } from "@/lib/budget/inflation";
import { computeScrutinyDelta } from "./scrutinyRules";

describe("inflation mandate scrutiny", () => {
  it("gives tapered relief inside the band and is continuous at both edges", () => {
    expect(computeScrutinyDelta(2, 2, 0)).toBeCloseTo(-0.25);
    expect(computeScrutinyDelta(2.25, 2, 0)).toBeCloseTo(-0.125);
    expect(computeScrutinyDelta(1.5, 2, 0)).toBeCloseTo(0);
    expect(computeScrutinyDelta(2.5, 2, 0)).toBeCloseTo(0);
    expect(computeScrutinyDelta(2.5001, 2, 0)).toBeCloseTo(0.0001);
  });

  it("penalizes equal large misses equally above and below an actual non-US mandate", () => {
    const target = getInflationTarget("FI", 2000);
    expect(target).toBe(6);
    expect(computeScrutinyDelta(target + 4, 2, 0, target)).toBeCloseTo(3.5);
    expect(computeScrutinyDelta(target - 4, 2, 0, target)).toBeCloseTo(3.5);
    expect(computeScrutinyDelta(target, 2, 0, target)).toBeCloseTo(-0.25);
  });

  it("escalates large above-target misses faster than the former formula below the cap", () => {
    const miss = 4;
    const delta = computeScrutinyDelta(2 + miss, 2, 0);
    expect(delta).toBeGreaterThan(miss * 0.5);
    expect(delta).toBeLessThan(8);
  });

  it("preserves growth contribution and dampens only net relief", () => {
    expect(computeScrutinyDelta(2, 1, 75)).toBeCloseTo(0.25);
    expect(computeScrutinyDelta(2, 3, 75)).toBeCloseTo(-0.375);
  });
});
