import type { FederalBudget } from "@/lib/db/types/budget";
import { withNationalBudgetCountry } from "@/lib/db/repositories/federalBudget";
import { effectiveByCategory } from "@/lib/appropriations/rules/programFunding";

export function resolveLookupsSupplyBudgets(input: {
  storedFederalBudgets: readonly FederalBudget[];
  supplyStart: number | null;
  supplyTurn: number;
}): FederalBudget[] {
  const { storedFederalBudgets, supplyStart, supplyTurn } = input;
  if (supplyStart === null) return [...storedFederalBudgets];
  return storedFederalBudgets.map((stored) => {
    const budget = withNationalBudgetCountry(stored);
    if (!budget.spending) return budget;
    // Resolve the original authorization once, before procurement and transfers share it.
    const byCategory = effectiveByCategory(budget, supplyTurn, supplyStart, "national");
    return { ...budget, spending: { ...budget.spending, byCategory } };
  });
}
