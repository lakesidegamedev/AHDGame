import {
  foreignOperationsControlGraph,
  foreignOperationsControllers,
} from "./foreignOperationsControl";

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
