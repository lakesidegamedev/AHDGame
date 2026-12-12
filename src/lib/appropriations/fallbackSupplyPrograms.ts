import type { Db } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { calculateFederalSpending } from "@/lib/budget/spending";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import type { FederalBudget } from "@/lib/db/types";
import type { SupplyScope } from "./programs";
import type { SupplyBudgetLine } from "./rules/programFunding";

/**
 * When appropriations is enabled on a world whose stored national budget was
 * computed before `spending.supplyPrograms` existed, derive the per-law
 * program lines on read and scale each category proportionally so the lines
 * reconcile identically to the stored `spending.byCategory` and `total`.
 */
export async function resolveFallbackNationalSupplyPrograms(
  db: Db,
  scope: SupplyScope
): Promise<SupplyBudgetLine[] | undefined> {
  if (scope.stateId) return undefined;
  const budget = await federalBudgetCollection<FederalBudget>(db).findOne({
    _id: getNationalBudgetId(scope.countryId),
  });
  if (!budget?.spending) return undefined;
  if (budget.spending.supplyPrograms && budget.spending.supplyPrograms.length > 0) {
    return undefined;
  }
  const storedByCategory = budget.spending.byCategory;
  if (!storedByCategory || Object.keys(storedByCategory).length === 0) {
    return undefined;
  }
  const calculated = await calculateFederalSpending(db, budget, budget.spending.debtInterest ?? 0);
  const rawLines = calculated.supplyPrograms;
  if (!rawLines || rawLines.length === 0) return undefined;

  const rawByCategory = new Map<string, number>();
  for (const line of rawLines) {
    if (line.annual > 0) {
      rawByCategory.set(line.category, (rawByCategory.get(line.category) ?? 0) + line.annual);
    }
  }

  return rawLines.map((line) => {
    const rawCatTotal = rawByCategory.get(line.category) ?? 0;
    const storedCatTotal = storedByCategory[line.category];
    if (
      rawCatTotal > 0 &&
      typeof storedCatTotal === "number" &&
      Number.isFinite(storedCatTotal) &&
      storedCatTotal >= 0
    ) {
      return {
        ...line,
        annual: (line.annual * storedCatTotal) / rawCatTotal,
      };
    }
    return line;
  });
}
