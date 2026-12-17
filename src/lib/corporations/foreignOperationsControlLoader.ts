import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { loadReservedCorporatePositionsByTarget } from "./reservedCorporateHoldings";
import {
  foreignOperationsControlGraph,
  foreignOperationsControllers,
} from "./foreignOperationsControl";

/** Resolve controlling relationships from one batched ownership snapshot. */
export async function loadForeignOperationsControlSnapshot(
  db: Db,
  preloaded?: readonly Corporation[]
) {
  const corporations =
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
  const ids = corporations.map((corporation) => corporation._id);
  const reserved = await loadReservedCorporatePositionsByTarget(db, ids);
  return {
    graph: foreignOperationsControlGraph(corporations, reserved),
    known: new Set(ids.map((id) => id.toString())),
  };
}

export async function loadForeignOperationsControllers(
  db: Db,
  corporationIds: readonly ObjectId[]
): Promise<Map<string, string[]>> {
  if (!corporationIds.length) return new Map();
  const { graph, known } = await loadForeignOperationsControlSnapshot(db);
  return new Map(
    corporationIds.map((id) => {
      const key = id.toString();
      return [key, foreignOperationsControllers(key, graph, known)];
    })
  );
}
