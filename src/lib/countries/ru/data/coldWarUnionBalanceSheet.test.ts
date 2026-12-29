import { describe, expect, it } from "vitest";
import { getInitialNationalBudgetsForPreset } from "@/lib/seeds/reference/budgets";
import {
  buildColdWarUnionBalanceSheet,
  buildColdWarUnionOpeningBudget,
} from "./coldWarUnionBalanceSheet";

describe("Cold War Union opening balance sheet", () => {
  it.each([
    ["1953-default", 200_100_000, 1_400_000_000_000, 27_500_000_000, 113_000_000_000],
    ["1979-default", 211_000_000, 1_764_900_000_000, 141_470_000_000, 334_952_000_000],
  ] as const)(
    "combines same-currency stocks for %s",
    (preset, population, gdp, principal, ceiling) => {
      const result = buildColdWarUnionBalanceSheet(preset);
      expect(result.population).toBe(population);
      expect(result.gdp).toBe(gdp);
      expect(result.treasuryBalance).toBe(-principal);
      expect(result.debt).toMatchObject({ principal, ceiling, interestRate: 0.02 });
    }
  );

  it("preserves the USSR's authored 1953 spending, grants and other revenue", () => {
    const original = getInitialNationalBudgetsForPreset("1953-default").find(
      (row) => row.countryId === "RU"
    );
    expect(original).toBeDefined();
    const budget = buildColdWarUnionOpeningBudget("1953-default");
    expect(budget.gdp).toBe(1_400_000_000_000);
    expect(budget.taxRates).toEqual(original?.taxRates);
    expect(budget.spending.byCategory).toEqual(original?.spending.byCategory);
    expect(budget.spending.stateGrants).toBe(44_000_000_000);
    expect(budget.revenue.other).toBe(113_000_000_000);
    expect(budget.otherRevenueGdpShareBaseline).toBe(113 / 1_400);
    expect(budget.spending.debtInterest).toBe(550_000_000);
    expect(budget.treasuryBalance).toBe(-27_500_000_000);
  });
});
