import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

/** Typed handle on the `lendLeaseTransfers` collection. */
export function lendLeaseTransfersCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("lendLeaseTransfers");
}
