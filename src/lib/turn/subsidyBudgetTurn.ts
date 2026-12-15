/**
 * Writes the annualized sector-subsidy cost line into budget
 * spending.byCategory every turn, keeping the figure current between
 * fiscal-year resets.
 *
 * Cost: sum of (qualifying sector.revenue × TURNS_PER_YEAR) per active subsidy,
 * grouped by owning budget (national to federalBudget, state to stateBudgets).
 *
 * Currency: per-sector revenue is normalized to ₳ via the owning corp's FX
 * before summation. Budget money fields are stored in the owning country's
 * currency, so the loader re-denominates to that currency. Costs here are
 * therefore same-unit with the budget doc; no conversion here, and none may be
 * added without removing the loader's.
 */

import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import {
  normalizeFederalSpending,
  normalizeStateSpending,
  SECTOR_SUBSIDIES_SPENDING_KEY,
} from "@/lib/budget/spending";
import { loadAnnualSubsidyCostMaps } from "@/lib/subsidies/subsidyBudgetCosts";
import { capSubsidyCostToGdp } from "@/lib/politicalEconomy/rules/subsidyReform";
import { isPoliticalEconomyV2Enabled } from "@/lib/politicalEconomy/runtimeFlag";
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
  const [
    { nationalCostByBudgetId, stateCostByStateId },
    allFederalBudgets,
    stateBudgets,
    politicalEconomyV2Enabled,
  ] = await Promise.all([
    loadAnnualSubsidyCostMaps(db),
    (await getFederalBudgetCollection(db)).find({}).toArray(),
    stateBudgetsCollection(db).find({}).toArray(),
    isPoliticalEconomyV2Enabled(db),
  ]);

  // Dissolved countries keep their budget doc but must not be simulated against
  // it; see `getRegisteredCountryIdSet`.
  const liveCountries = await getRegisteredCountryIdSet(db);
  const federalBudgets = allFederalBudgets.filter((b) =>
    liveCountries.has(String(b.countryId ?? b._id))
  );

  const now = new Date();
  let updatedCount = 0;
  const writes: Promise<unknown>[] = [];
  const fedBulkOps: AnyBulkWriteOperation<FederalBudget>[] = [];
  const stateBulkOps: AnyBulkWriteOperation<StateBudget>[] = [];

  for (const budget of federalBudgets) {
    const rawCost = nationalCostByBudgetId.get(budget._id) ?? 0;
    const cap = politicalEconomyV2Enabled
      ? capSubsidyCostToGdp({ rawAnnualCost: rawCost, jurisdictionGdp: budget.gdp ?? 0 })
      : null;
    const cost = cap ? cap.cappedAnnualCost : rawCost;
    const fillRatio = cap ? cap.budgetFillRatio : 1;
    const spending = normalizeFederalSpending({
      ...budget.spending,
      byCategory: {
        ...(budget.spending?.byCategory ?? {}),
        [SECTOR_SUBSIDIES_SPENDING_KEY]: cost,
      },
    });
    const surplus = budget.revenue.total - spending.total;
    const currentCost = budget.spending?.byCategory?.[SECTOR_SUBSIDIES_SPENDING_KEY] ?? 0;
    const fillChanged =
      politicalEconomyV2Enabled && (budget.subsidyBudgetFillRatio ?? 1) !== fillRatio;
    if (
      currentCost === spending.byCategory[SECTOR_SUBSIDIES_SPENDING_KEY] &&
      budget.spending?.total === spending.total &&
      budget.surplus === surplus &&
      !fillChanged
    ) {
      continue;
    }

    if (politicalEconomyV2Enabled) {
      fedBulkOps.push({
        updateOne: {
          filter: { _id: budget._id },
          update: {
            $set: { spending, surplus, subsidyBudgetFillRatio: fillRatio, updatedAt: now },
          },
        },
      });
    } else {
      writes.push(
        federalBudgetCollection(db)
          .updateOne({ _id: budget._id }, { $set: { spending, surplus, updatedAt: now } })
          .then(() => {
            updatedCount++;
          })
      );
    }
  }

  for (const budget of stateBudgets) {
    const rawCost = stateCostByStateId.get(budget._id) ?? 0;
    const cap = politicalEconomyV2Enabled
      ? capSubsidyCostToGdp({ rawAnnualCost: rawCost, jurisdictionGdp: budget.stateGdp ?? 0 })
      : null;
    const cost = cap ? cap.cappedAnnualCost : rawCost;
    const fillRatio = cap ? cap.budgetFillRatio : 1;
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
    const fillChanged =
      politicalEconomyV2Enabled && (budget.subsidyBudgetFillRatio ?? 1) !== fillRatio;
    if (
      currentCost === spending.byCategory[SECTOR_SUBSIDIES_SPENDING_KEY] &&
      budget.spending?.total === spending.total &&
      budget.surplus === surplus &&
      !fillChanged
    ) {
      continue;
    }

    if (politicalEconomyV2Enabled) {
      stateBulkOps.push({
        updateOne: {
          filter: { _id: budget._id },
          update: {
            $set: { spending, surplus, subsidyBudgetFillRatio: fillRatio, updatedAt: now },
          },
        },
      });
    } else {
      writes.push(
        stateBudgetsCollection(db)
          .updateOne({ _id: budget._id }, { $set: { spending, surplus, updatedAt: now } })
          .then(() => {
            updatedCount++;
          })
      );
    }
  }

  if (fedBulkOps.length > 0) {
    writes.push(
      federalBudgetCollection(db)
        .bulkWrite(fedBulkOps, { ordered: false })
        .then(() => {
          updatedCount += fedBulkOps.length;
        })
    );
  }
  if (stateBulkOps.length > 0) {
    writes.push(
      stateBudgetsCollection(db)
        .bulkWrite(stateBulkOps, { ordered: false })
        .then(() => {
          updatedCount += stateBulkOps.length;
        })
    );
  }

  await Promise.all(writes);
  return updatedCount;
}
