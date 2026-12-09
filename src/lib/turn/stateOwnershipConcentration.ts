/** Refresh each country's state ownership concentration from live sector revenue. */
import type { CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { computeStateOwnershipConcentrations } from "@/lib/nationalization/concentration";
import { logger } from "../observability/logger";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

export async function processStateOwnershipConcentration(
  turn: number
): Promise<{ countriesUpdated: number }> {
  const db = await getDb();
  const budgets = await federalBudgetCollection(db)
    .find({}, { projection: { countryId: 1 } })
    .toArray();

  try {
    const countryIds = budgets.map((budget) => budget.countryId as CountryId);
    const fx = await loadFxRatesByCurrency(db);
    const values = await computeStateOwnershipConcentrations(db, countryIds, fx);
    if (countryIds.length)
      await federalBudgetCollection(db).bulkWrite(
        countryIds.map((countryId) => ({
          updateOne: {
            filter: { countryId },
            update: {
              $set: {
                stateOwnershipConcentration: values.get(countryId) ?? 0,
                stateOwnershipConcentrationUpdatedAtTurn: turn,
              },
            },
          },
        })),
        { ordered: false }
      );
    return { countriesUpdated: countryIds.length };
  } catch (error) {
    logger.error("SOCI", "failed to recompute concentration", error);
    throw error;
  }
}
