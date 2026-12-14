import type { Collection, Db } from "mongodb";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import type { SupplyBudget } from "./service";

/** Prepare standing authority before opening the docket. Keep existing grants and delegation. */
async function protectBudgets(collection: Collection<SupplyBudget>) {
  await collection.updateMany(
    { legislativeSupply: { $exists: false } },
    { $set: { legislativeSupply: { revision: 0, grants: [], carryForwardOnLapse: true } } }
  );
  await collection.updateMany(
    {
      "legislativeSupply.revision": { $exists: true },
      "legislativeSupply.carryForwardOnLapse": { $ne: true },
    },
    {
      $set: { "legislativeSupply.carryForwardOnLapse": true },
      $inc: { "legislativeSupply.revision": 1 },
    }
  );
  if (
    await collection.findOne(
      { "legislativeSupply.carryForwardOnLapse": { $ne: true } },
      { projection: { _id: 1 } }
    )
  ) {
    throw new Error("Budget continuity could not be verified");
  }
}

export async function prepareBudgetContinuity(db: Db) {
  await Promise.all([
    protectBudgets(federalBudgetCollection<SupplyBudget>(db)),
    protectBudgets(stateBudgetsCollection<SupplyBudget>(db)),
    protectBudgets(regionalBudgetsCollection<SupplyBudget>(db)),
  ]);
}
