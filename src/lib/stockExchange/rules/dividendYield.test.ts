import { describe, expect, it } from "vitest";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { dividendYieldPerTurn, yieldFromPayoutPool } from "./dividendYield";

describe("yieldFromPayoutPool", () => {
  it("divides the pool by shares and price", () => {
    expect(
      yieldFromPayoutPool({ payoutPoolPerTurn: 50, totalShares: 1000, sharePrice: 1 })
    ).toBeCloseTo(0.05, 9);
  });

  it("returns null when a figure cannot produce a yield", () => {
    expect(
      yieldFromPayoutPool({ payoutPoolPerTurn: 0, totalShares: 1000, sharePrice: 1 })
    ).toBeNull();
    expect(
      yieldFromPayoutPool({ payoutPoolPerTurn: 50, totalShares: 0, sharePrice: 1 })
    ).toBeNull();
    expect(
      yieldFromPayoutPool({ payoutPoolPerTurn: 50, totalShares: 1000, sharePrice: 0 })
    ).toBeNull();
  });
});

describe("dividendYieldPerTurn", () => {
  it("converts a per-day income into a per-turn yield", () => {
    const yieldPct = dividendYieldPerTurn({
      // 100 per turn of income, half paid out, over 1000 shares priced at 1.
      incomePerDay: 100 * TURNS_PER_DAY,
      dividendRate: 50,
      totalShares: 1000,
      sharePrice: 1,
    });
    expect(yieldPct).toBeCloseTo(0.05, 9);
  });

  it("caps the pool at income", () => {
    const yieldPct = dividendYieldPerTurn({
      incomePerDay: TURNS_PER_DAY * 100,
      // A rate above 100 can only ever pay the income itself: 100 per turn
      // across 100 shares at a price of 1 is a 100% yield.
      dividendRate: 400,
      totalShares: 100,
      sharePrice: 1,
    });
    expect(yieldPct).toBeCloseTo(1, 9);
  });

  it("returns null without income, a rate or a price", () => {
    const base = { incomePerDay: 2400, dividendRate: 40, totalShares: 1000, sharePrice: 2 };
    expect(dividendYieldPerTurn({ ...base, incomePerDay: null })).toBeNull();
    expect(dividendYieldPerTurn({ ...base, dividendRate: 0 })).toBeNull();
    expect(dividendYieldPerTurn({ ...base, sharePrice: 0 })).toBeNull();
    expect(dividendYieldPerTurn({ ...base, incomePerDay: -5 })).toBeNull();
  });
});
