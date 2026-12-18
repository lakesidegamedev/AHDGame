import { describe, expect, it } from "vitest";
import { TURNS_PER_DAY, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { subsidyReceived } from "@/lib/corporations/rules/revenueEffects";
import {
  SUBSIDY_COST_MULTIPLIER,
  SUBSIDY_MARGIN_BONUS,
  annualSubsidyCostFromDailyRevenue,
  annualizeDailySectorRevenue,
} from "./subsidyCost";

describe("subsidyCost rules", () => {
  it("matches delivered per-turn subsidy times turns per year times deadweight factor", () => {
    const hourlyRevenue = 1_000_000;
    const storedDailyRevenue = hourlyRevenue * TURNS_PER_DAY;
    const deliveredPerTurn = subsidyReceived(hourlyRevenue, SUBSIDY_MARGIN_BONUS);
    const deadweightFactor = SUBSIDY_COST_MULTIPLIER / (SUBSIDY_MARGIN_BONUS / 100);
    const expectedAnnualFiscalCost = deliveredPerTurn * TURNS_PER_YEAR * deadweightFactor;
    const gameDaysPerYear = TURNS_PER_YEAR / TURNS_PER_DAY;

    expect(annualizeDailySectorRevenue(storedDailyRevenue)).toBeCloseTo(
      hourlyRevenue * TURNS_PER_YEAR,
      10
    );
    expect(annualSubsidyCostFromDailyRevenue(storedDailyRevenue, 100)).toBeCloseTo(
      expectedAnnualFiscalCost,
      10
    );
    expect(annualSubsidyCostFromDailyRevenue(storedDailyRevenue, 100)).toBeCloseTo(
      storedDailyRevenue * gameDaysPerYear * SUBSIDY_COST_MULTIPLIER,
      10
    );
  });

  it("clamps intensity to [0, 200] and guards non-finite or non-positive inputs", () => {
    expect(annualSubsidyCostFromDailyRevenue(1_000, 0)).toBe(0);
    expect(annualSubsidyCostFromDailyRevenue(1_000, -50)).toBe(0);
    expect(annualSubsidyCostFromDailyRevenue(1_000, 50)).toBeCloseTo(
      annualSubsidyCostFromDailyRevenue(1_000, 100) * 0.5,
      10
    );
    expect(annualSubsidyCostFromDailyRevenue(1_000, 300)).toBeCloseTo(
      annualSubsidyCostFromDailyRevenue(1_000, 200),
      10
    );
    expect(annualSubsidyCostFromDailyRevenue(-500, 100)).toBe(0);
    expect(annualSubsidyCostFromDailyRevenue(Number.NaN, 100)).toBe(0);
    expect(annualizeDailySectorRevenue(-10)).toBe(0);
  });
});
