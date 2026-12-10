import type { Db } from "mongodb";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

/** Load the locked issuers for a batch of outstanding primary offers. */
export async function loadLockedSovereignBudgets(
  db: Db,
  budgetIds: readonly string[],
  turn: number
): Promise<Set<string>> {
  if (!budgetIds.length) return new Set();
  const rows = await federalBudgetCollection(db)
    .find(
      { _id: { $in: [...new Set(budgetIds)] }, marketAccessLockedUntilTurn: { $gt: turn } },
      {
        projection: { _id: 1 },
      }
    )
    .toArray();
  return new Set(rows.map((row) => row._id));
}
