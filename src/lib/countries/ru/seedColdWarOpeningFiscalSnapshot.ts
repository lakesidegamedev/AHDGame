import type { Db } from "mongodb";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { buildColdWarUnionOpeningBudget } from "./data/coldWarUnionBalanceSheet";

/** Restore the authored opening amounts after the law book has been installed. */
export async function seedColdWarOpeningFiscalSnapshot(
  db: Db,
  preset: string,
  freshUnionWorld: boolean
): Promise<void> {
  if (!freshUnionWorld || preset !== "1953-default") return;
  const budgets = federalBudgetCollection(db);
  const current = await budgets.findOne({ _id: "RU", countryId: "RU" });
  if (!current) throw new Error("Missing Soviet opening budget");
  const opening = buildColdWarUnionOpeningBudget(preset);
  const other = opening.revenue.other;
  const totalRevenue = current.revenue.total - current.revenue.other + other;
  const byCategory = opening.spending.byCategory;
  const stateGrants = opening.spending.stateGrants;
  const debtInterest = current.spending.debtInterest;
  const totalSpending =
    Object.values(byCategory).reduce((sum, amount) => sum + amount, 0) + stateGrants + debtInterest;
  if (![other, totalRevenue, stateGrants, debtInterest, totalSpending].every(Number.isFinite))
    throw new Error("Invalid Soviet opening fiscal amounts");
  await budgets.updateOne(
    { _id: "RU", countryId: "RU" },
    {
      $set: {
        "revenue.other": other,
        "revenue.total": totalRevenue,
        spending: {
          ...current.spending,
          byCategory,
          stateGrants,
          debtInterest,
          total: totalSpending,
        },
        surplus: totalRevenue - totalSpending,
      },
    }
  );
}
