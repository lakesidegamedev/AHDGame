import type { FederalBudget } from "@/lib/db/types/budget";
import { withNationalBudgetCountry } from "@/lib/db/repositories/federalBudget";
import {
  effectiveByCategory,
  fiscalSupply,
  suppliedCategories,
} from "@/lib/appropriations/rules/programFunding";

export function resolveLookupsSupplyBudgets(input: {
  storedFederalBudgets: readonly FederalBudget[];
  supplyStart: number | null;
  supplyTurn: number;
  politicalEconomyV2Enabled: boolean;
  annualOwners: ReadonlySet<string> | undefined;
}): FederalBudget[] {
  const { storedFederalBudgets, supplyStart, supplyTurn, politicalEconomyV2Enabled, annualOwners } =
    input;
  if (supplyStart === null) return [...storedFederalBudgets];
  return storedFederalBudgets.map((stored) => {
    const budget = withNationalBudgetCountry(stored);
    if (politicalEconomyV2Enabled && budget.spending) {
      // Resolve the original authorization once, before procurement and transfers share it.
      const byCategory = effectiveByCategory(budget, supplyTurn, supplyStart, "national");
      return { ...budget, spending: { ...budget.spending, byCategory } };
    }
    const supply =
      budget.countryId && annualOwners?.has(budget.countryId)
        ? undefined
        : fiscalSupply(
            budget.countryId,
            budget.legislativeSupply,
            supplyTurn,
            supplyStart,
            "national"
          );
    if (!supply || !budget.spending) return budget;
    return {
      ...budget,
      spending: {
        ...budget.spending,
        byCategory: suppliedCategories(
          budget.spending.byCategory ?? {},
          budget.spending.supplyPrograms,
          supply
        ),
      },
    };
  });
}
