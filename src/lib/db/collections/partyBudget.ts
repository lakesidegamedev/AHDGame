import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { PartyBudget } from "@/lib/db/types/partyBudget";

/**
 * Get the partyBudget collection.
 *
 * This collection stores party budgets for GOTV (Get Out The Vote) campaigns,
 * tracking allocations and spending across different demographic groups.
 */
export async function getPartyBudgetCollection(existingDb?: Db) {
  const db = existingDb ?? (await getDb());
  return db.collection<PartyBudget>("partyBudget");
}
