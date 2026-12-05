/**
 * National-turn phase: recompute each country's State Ownership Concentration
 * Index (SOCI) from live corporate-sector revenue and persist it to the
 * federalBudget doc (rebalance 2026-06-24). Runs every turn for every country
 * (a country with no state-owned corp recomputes to 0), so SOCI tracks both
 * nationalizations and private-economy growth without artificial decay.
 */
import type { CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { computeStateOwnershipConcentrations } from "@/lib/nationalization/concentration";
import { logger } from "../observability/logger";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

export async function processStateOwnershipConcentration(
  turn: number
): Promise<{ countriesUpdated: number }> {
  const db = await getDb();
  const budgets = await (
    await getFederalBudgetCollection(db)
  )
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
