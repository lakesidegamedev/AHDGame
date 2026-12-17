import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { foreignOperationsRestrictionsCollection } from "@/lib/db/repositories/foreignOperationsRestrictions";
import { loadForeignOperationsControlSnapshot } from "@/lib/corporations/foreignOperationsControlLoader";
import { foreignOperationsControllers } from "@/lib/corporations/foreignOperationsControl";

/** Resolve all NPP restrictions from the turn's shared snapshot. */
export async function loadNppForeignOperationMarkets(
  db: Db,
  turn: number,
  cohort: readonly Corporation[],
  preloaded?: readonly Corporation[]
): Promise<Map<string, Set<string>>> {
  const policies = await foreignOperationsRestrictionsCollection(db)
    .find({
      $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: turn } }],
    })
    .toArray();
  const result = new Map<string, Set<string>>();
  if (!policies.length) return result;
  const { graph, known } = await loadForeignOperationsControlSnapshot(db, preloaded);
  const byController = new Map<string, Set<string>>();
  for (const policy of policies) {
    const id = policy.corporationId.toString();
    const markets = byController.get(id) ?? new Set<string>();
    markets.add(JSON.stringify([policy.hostCountryId, policy.sectorType]));
    byController.set(id, markets);
  }
  for (const corp of cohort) {
    const id = corp._id.toString();
    const markets = new Set<string>();
    for (const controller of foreignOperationsControllers(id, graph, known))
      for (const market of byController.get(controller) ?? []) markets.add(market);
    if (markets.size) result.set(id, markets);
  }
  return result;
}
