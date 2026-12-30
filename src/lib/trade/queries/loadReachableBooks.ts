import type { Db } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import type { ReachableBookEntry, ReachableBooksDoc } from "@/lib/trade/reachableBook";
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";

/**
 * Load the latest turn's reachable books.
 *
 * Returns `null` when no snapshot has them. Callers MUST treat null as
 * "fall back to the previous global-aggregate behaviour" rather than as "no
 * room", or a world mid-upgrade would show every market closed.
 */
const reachableBooksCache = createDbScopedCache<{
  turn: number;
  promise: Promise<ReachableBooksDoc | null>;
}>();

export async function loadReachableBooks(
  db: Db,
  observedTurn?: number
): Promise<ReachableBooksDoc | null> {
  if (typeof observedTurn === "number") {
    const cached = reachableBooksCache.peek(db);
    if (cached && cached.turn === observedTurn) return cached.promise;
    const forget = () => {
      if (reachableBooksCache.peek(db)?.promise === promise) reachableBooksCache.delete(db);
    };
    const promise: Promise<ReachableBooksDoc | null> = tradeFlowSnapshotsCollection(db)
      .findOne(
        { books: { $exists: true }, turn: observedTurn },
        { sort: { turn: -1 }, projection: { books: 1 } }
      )
      .then((doc) => {
        // The turn may still be writing its books. Only a real answer is worth keeping.
        if (!doc?.books) forget();
        return doc?.books ?? null;
      })
      .catch((err) => {
        forget();
        throw err;
      });
    reachableBooksCache.set(db, { turn: observedTurn, promise });
    return promise;
  }
  const doc = await tradeFlowSnapshotsCollection(db).findOne(
    { books: { $exists: true } },
    { sort: { turn: -1 }, projection: { books: 1 } }
  );
  return doc?.books ?? null;
}

/** One country's book for one commodity, or undefined when absent. */
export function bookFor(
  books: ReachableBooksDoc | null,
  countryId: string,
  commodity: CommodityType
): ReachableBookEntry | undefined {
  return books?.[countryId]?.[commodity];
}

/**
 * Pivot the stored `country -> commodity` cube into `country -> entry` for ONE
 * commodity, which is the shape a per-commodity API row wants. Returns
 * undefined when no books exist, so the field is simply absent from the payload
 * and the client can tell "not available" from "all zero".
 */
export function reachableBooksFor(
  books: ReachableBooksDoc | null,
  commodity: CommodityType
): Record<string, ReachableBookEntry> | undefined {
  if (!books) return undefined;
  const out: Record<string, ReachableBookEntry> = {};
  for (const [countryId, byCommodity] of Object.entries(books)) {
    const entry = byCommodity?.[commodity];
    if (entry) out[countryId] = entry;
  }
  return out;
}
