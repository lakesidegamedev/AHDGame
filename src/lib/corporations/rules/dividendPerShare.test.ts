import { describe, expect, it } from "vitest";
import { buildDividendPerShare, dividendPerShare } from "./dividendPerShare";

describe("dividendPerShare", () => {
  it("splits the pool across the denominator", () => {
    expect(dividendPerShare(150_000, 1_000_000)).toBeCloseTo(0.15, 9);
  });

  it("returns zero without a pool or a holder", () => {
    expect(dividendPerShare(0, 1_000)).toBe(0);
    expect(dividendPerShare(-5, 1_000)).toBe(0);
    expect(dividendPerShare(500, 0)).toBe(0);
  });
});

describe("buildDividendPerShare", () => {
  it("reconciles: per-share times the denominator equals the pool", () => {
    const view = buildDividendPerShare({
      payoutPoolPerDay: 84_000,
      paidLastTurnPerDay: 42_000,
      denominator: 1_000_000,
    });
    expect(view.denominator).toBe(1_000_000);
    expect(view.indicativePerDay * view.denominator).toBeCloseTo(84_000, 4);
    expect(view.lastTurnPerDay * view.denominator).toBeCloseTo(42_000, 4);
  });

  it("reports zero when the engine paid nothing", () => {
    const view = buildDividendPerShare({
      payoutPoolPerDay: 0,
      paidLastTurnPerDay: 0,
      denominator: 1_000_000,
    });
    expect(view.indicativePerDay).toBe(0);
    expect(view.lastTurnPerDay).toBe(0);
  });
});
