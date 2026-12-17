import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `industryConcentrationHistory` collection. Every read and
 * write of this collection goes through a handle from here; the data access
 * ratchet rejects a direct `.collection("industryConcentrationHistory")`
 * anywhere else.
 */
export function industryConcentrationHistoryCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("industryConcentrationHistory");
}
