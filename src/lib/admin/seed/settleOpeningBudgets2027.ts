import type { Db } from "mongodb";
import { refreshNationalBudgetRevenue } from "@/lib/budget/revenue";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { LAW_COUNTRY_IDS } from "@/lib/politicalLegislation/types";

/**
 * Price the opening budgets of countries outside the player law book once laws
 * and companies exist. Player-book countries are fitted by their own seeder.
 */
export async function settleOpeningBudgets2027(
  db: Db,
  log: (message: string) => void
): Promise<void> {
  const lawBudgetIds = LAW_COUNTRY_IDS.map((id) => getNationalBudgetId(id));
  const budgets = await federalBudgetCollection(db)
    .find({ _id: { $nin: lawBudgetIds } }, { projection: { _id: 1 } })
    .toArray();
  if (budgets.length === 0) return;
  const settled = await refreshNationalBudgetRevenue(
    db,
    budgets.map((budget) => String(budget._id))
  );
  log(`Settled ${settled} opening national budget(s)`);
}
