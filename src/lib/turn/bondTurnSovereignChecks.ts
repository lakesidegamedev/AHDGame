import { Db } from "mongodb";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { sovereignCrisisDecisionsCollection } from "@/lib/db/repositories/sovereignCrisisDecisions";

export async function readSovereignActionCandidates(db: Db) {
  if (!(db instanceof Db)) return { crisis: true, legislative: true };
  const [pending, proposal] = await Promise.all([
    federalBudgetCollection(db).findOne(
      { sovereignCrisisState: "crisisPending" },
      { projection: { _id: 1 } }
    ),
    sovereignCrisisDecisionsCollection(db).findOne(
      { state: "executiveProposed" },
      { projection: { _id: 1 } }
    ),
  ]);
  return { crisis: !!pending, legislative: !!proposal };
}
