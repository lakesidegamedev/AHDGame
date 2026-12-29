/**
 * Writes the annualized sector-subsidy cost line into budget
 * spending.byCategory every turn, keeping the figure current between
 * fiscal-year resets.
 *
 * Cost: annualized qualifying sector daily revenue (`TURNS_PER_YEAR / TURNS_PER_DAY`)
 * times `SUBSIDY_COST_MULTIPLIER` per active subsidy, grouped by owning budget
 * (national to federalBudget, state to stateBudgets).
 *
 * Currency: per-sector revenue is normalized to ₳ via the sector's host FX
 * before summation, then re-denominated into the granting country's currency.
 */

import type { Db } from "mongodb";
import {
  normalizeFederalSpending,
  normalizeStateSpending,
  SECTOR_SUBSIDIES_SPENDING_KEY,
} from "@/lib/budget/spending";
import { loadAnnualSubsidyCostMaps } from "@/lib/subsidies/subsidyBudgetCosts";
import { getRegisteredCountryIdSet } from "@/lib/country/registeredCountries";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";

export { SUBSIDY_COST_MULTIPLIER } from "@/lib/subsidies/subsidyBudgetCosts";

/**
 * Compute per-turn subsidy costs and write them to the budget documents.
 * Returns the number of budget documents updated.
 */
export async function processSubsidyBudget(db: Db): Promise<number> {
  const [{ nationalCostByBudgetId, stateCostByStateId }, allFederalBudgets, stateBudgets] =
    await Promise.all([
      loadAnnualSubsidyCostMaps(db),
      (await getFederalBudgetCollection(db)).find({}).toArray(),
      stateBudgetsCollection(db).find({}).toArray(),
    ]);

  // Dissolved countries keep their budget doc but must not be simulated against
  // it; see `getRegisteredCountryIdSet`.
  const liveCountries = await getRegisteredCountryIdSet(db);
  const federalBudgets = allFederalBudgets.filter((b) =>
    liveCountries.has(String(b.countryId ?? b._id))
  );

  const now = new Date();
  const federalOps: Array<{
    updateOne: {
      filter: { _id: (typeof federalBudgets)[number]["_id"] };
      update: {
        $set: {
          spending: ReturnType<typeof normalizeFederalSpending>;
          surplus: number;
          updatedAt: Date;
        };
      };
    };
  }> = [];
  const stateOps: Array<{
    updateOne: {
      filter: { _id: (typeof stateBudgets)[number]["_id"] };
      update: {
        $set: {
          spending: ReturnType<typeof normalizeStateSpending>;
          surplus: number;
          updatedAt: Date;
        };
      };
    };
  }> = [];

  for (const budget of federalBudgets) {
    const cost = nationalCostByBudgetId.get(budget._id) ?? 0;
    const spending = normalizeFederalSpending({
      ...budget.spending,
      byCategory: {
        ...(budget.spending?.byCategory ?? {}),
        [SECTOR_SUBSIDIES_SPENDING_KEY]: cost,
      },
    });
    const surplus = budget.revenue.total - spending.total;
    const currentCost = budget.spending?.byCategory?.[SECTOR_SUBSIDIES_SPENDING_KEY] ?? 0;
    if (
      currentCost === spending.byCategory[SECTOR_SUBSIDIES_SPENDING_KEY] &&
      budget.spending?.total === spending.total &&
      budget.surplus === surplus
    ) {
      continue;
    }

    federalOps.push({
      updateOne: {
        filter: { _id: budget._id },
        update: { $set: { spending, surplus, updatedAt: now } },
      },
    });
  }

  for (const budget of stateBudgets) {
    const cost = stateCostByStateId.get(budget._id) ?? 0;
    const spending = normalizeStateSpending({
      ...budget.spending,
      byCategory: {
        ...(budget.spending?.byCategory ?? {}),
        [SECTOR_SUBSIDIES_SPENDING_KEY]: cost,
      },
    });
    // `surplus` is the annual flow. `balance` is cash, settled per turn by the
    // regional debt phase; writing the annual surplus into it made that phase
    // borrow (or bank) a whole year's deficit every turn.
    const surplus = budget.revenue.total - spending.total;
    const currentCost = budget.spending?.byCategory?.[SECTOR_SUBSIDIES_SPENDING_KEY] ?? 0;
    if (
      currentCost === spending.byCategory[SECTOR_SUBSIDIES_SPENDING_KEY] &&
      budget.spending?.total === spending.total &&
      budget.surplus === surplus
    ) {
      continue;
    }

    stateOps.push({
      updateOne: {
        filter: { _id: budget._id },
        update: { $set: { spending, surplus, updatedAt: now } },
      },
    });
  }

  await Promise.all([
    federalOps.length > 0
      ? federalBudgetCollection(db).bulkWrite(federalOps, { ordered: false })
      : Promise.resolve(),
    stateOps.length > 0
      ? stateBudgetsCollection(db).bulkWrite(stateOps, { ordered: false })
      : Promise.resolve(),
  ]);
  return federalOps.length + stateOps.length;
}
