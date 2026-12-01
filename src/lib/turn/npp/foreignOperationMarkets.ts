import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { foreignOperationsRestrictionsCollection } from "@/lib/db/repositories/foreignOperationsRestrictions";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { loadReservedCorporatePositionsByTarget } from "@/lib/corporations/reservedCorporateHoldings";
import {
  foreignOperationsControlGraph,
  foreignOperationsControllers,
} from "@/lib/corporations/foreignOperationsControl";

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
  const corps =
    preloaded ??
    (await corporationsCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            shareholders: 1,
            totalShares: 1,
            superShareMultiplier: 1,
            publicFloat: 1,
            pendingShareIssuance: 1,
            pendingIpoShares: 1,
          },
        }
      )
      .toArray());
  const reserved = await loadReservedCorporatePositionsByTarget(
    db,
    corps.map((corp) => corp._id)
  );
  const graph = foreignOperationsControlGraph(corps, reserved);
  const known = new Set(corps.map((corp) => corp._id.toString()));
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
