import type { Db } from "mongodb";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import { processFormulaGrants } from "@/lib/budget/grants";
import { openingRegionalGrantBudget } from "@/lib/budget/rules/formulaGrants";
import { federalSurplus } from "@/lib/budget/federalSurplus";

/** Reconcile fresh regional receipts before snapshots and v2 opening claims are built. */
export async function seedUS2027Grants(db: Db): Promise<void> {
  const budget = await federalBudgetCollection<FederalBudget>(db).findOne({ countryId: "US" });
  if (!budget) throw new Error("US grant opening needs its national budget");
  const [distribution, regions] = await Promise.all([
    processFormulaGrants(db, budget.revenue.total, "US"),
    stateBudgetsCollection<StateBudget>(db).find({ countryId: "US" }).toArray(),
  ]);
  const total = Object.values(distribution).reduce((sum, n) => sum + n, 0);
  if (regions.length !== Object.keys(distribution).length)
    throw new Error("US opening grants need every regional budget");
  const spending = {
    ...budget.spending,
    stateGrants: total,
    total: budget.spending.total - budget.spending.stateGrants + total,
  };
  await federalBudgetCollection(db).updateOne(
    { _id: budget._id, countryId: "US" },
    { $set: { spending, surplus: federalSurplus({ revenue: budget.revenue, spending }) } }
  );
  await stateBudgetsCollection<StateBudget>(db).bulkWrite(
    regions.map((region) => {
      const grant = distribution[region.stateId];
      if (grant === undefined) throw new Error(`No opening grant for ${region.stateId}`);
      const next = openingRegionalGrantBudget({
        revenue: region.revenue.total,
        oldGrant: region.revenue.federalGrants,
        newGrant: grant,
        spending: region.spending.byCategory,
      });
      return {
        updateOne: {
          filter: { _id: region._id, countryId: "US" },
          update: {
            $set: {
              "revenue.federalGrants": grant,
              "revenue.total": next.revenue,
              "spending.byCategory": next.byCategory,
              "spending.total": next.spending,
              surplus: next.surplus,
            },
          },
        },
      };
    })
  );
}

import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
