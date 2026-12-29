import { describe, expect, it } from "vitest";
import { getNationalBudgetSeedConfigsForPreset, buildNationalBudgetSeed } from "../budgets";
import { capOpeningDeficit, MAX_OPENING_DEFICIT_GDP_SHARE_2027 } from "./capOpeningDeficit";

const book = {
  gdp: 1000,
  baselineSpendingByCategory: { defense: 300, other: 100 },
  baselineStateGrants: 100,
};

describe("opening deficit cap", () => {
  it("shrinks an unaffordable book to the limit and keeps its mix", () => {
    const fitted = capOpeningDeficit(book, { annualRevenue: 400, annualDebtService: 50 });
    const { defense, other } = fitted.baselineSpendingByCategory;
    expect(defense + other + fitted.baselineStateGrants).toBeGreaterThan(397);
    expect(defense + other + fitted.baselineStateGrants).toBeLessThanOrEqual(400);
    expect(defense / other).toBeCloseTo(3, 1);
  });
  it("leaves an affordable book alone", () => {
    expect(capOpeningDeficit(book, { annualRevenue: 500, annualDebtService: 50 })).toBe(book);
  });
  it("opens every 2027 country without a law book inside the limit", () => {
    for (const config of getNationalBudgetSeedConfigsForPreset("2027-default")) {
      if (!["UKR", "IN", "AU", "KR", "TW", "SA", "IR", "MX", "ZA"].includes(config.countryId))
        continue;
      const { revenue, spending, gdp } = buildNationalBudgetSeed(config);
      expect(
        (spending.total - revenue.total) / gdp,
        `${config.countryId} opens too far in the red`
      ).toBeLessThanOrEqual(MAX_OPENING_DEFICIT_GDP_SHARE_2027 + 1e-6);
    }
  });
});
