import type { Corporation } from "@/lib/db/types";
import { getControllingCorporateParent } from "./corporateOwnership";
import {
  corporationWithReservedHoldings,
  type ReservedCorporatePosition,
} from "./reservedCorporateHoldings";

/** Build once from a coherent corporation and reserved-holdings snapshot. */
export function foreignOperationsControlGraph(
  corporations: readonly Corporation[],
  reservedByTarget: ReadonlyMap<string, ReservedCorporatePosition[]>
): ReadonlyMap<string, string> {
  const parentOf = new Map<string, string>();
  for (const corp of corporations) {
    const id = corp._id.toString();
    const parent = getControllingCorporateParent(
      corporationWithReservedHoldings(corp, reservedByTarget.get(id) ?? [])
    );
    if (parent) parentOf.set(id, parent.corporationId.toString());
  }
  return parentOf;
}

/** A cycle or incomplete parent snapshot must not silently permit entry. */
export function foreignOperationsControllers(
  corporationId: string,
  parentOf: ReadonlyMap<string, string>,
  knownCorporations: ReadonlySet<string>
): string[] {
  const controllers: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = corporationId;
  while (current) {
    if (seen.has(current) || !knownCorporations.has(current))
      throw new Error("Invalid corporate control snapshot");
    seen.add(current);
    controllers.push(current);
    current = parentOf.get(current);
  }
  return controllers;
}

/** Resolve several chains together without loading unrelated corporations. */
export async function loadForeignOperationsControllers(
  db: import("mongodb").Db,
  corporationIds: readonly import("mongodb").ObjectId[]
): Promise<Map<string, string[]>> {
  const { corporationsCollection } = await import("@/lib/db/repositories/corporations");
  const { loadReservedCorporatePositionsByTarget } = await import("./reservedCorporateHoldings");
  const { ObjectId } = await import("mongodb");
  const pending = new Set(corporationIds.map((id) => id.toString()));
  const known = new Set<string>();
  const parentOf = new Map<string, string>();
  while (pending.size > 0) {
    const ids = [...pending].filter((id) => !known.has(id));
    pending.clear();
    if (!ids.length) break;
    const objectIds = ids.map((id) => new ObjectId(id));
    const [rows, reserved] = await Promise.all([
      corporationsCollection(db)
        .find(
          { _id: { $in: objectIds } },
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
        .toArray(),
      loadReservedCorporatePositionsByTarget(db, objectIds),
    ]);
    if (rows.length !== ids.length) throw new Error("Incomplete corporate control snapshot");
    const batch = foreignOperationsControlGraph(rows, reserved);
    for (const id of ids) known.add(id);
    for (const [id, parent] of batch) {
      parentOf.set(id, parent);
      if (!known.has(parent)) pending.add(parent);
    }
  }
  return new Map(
    corporationIds.map((id) => [
      id.toString(),
      foreignOperationsControllers(id.toString(), parentOf, known),
    ])
  );
}
