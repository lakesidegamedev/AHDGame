import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

/** Typed handle on the `retentionDownsampleStates` collection. */
export function retentionDownsampleStatesCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("retentionDownsampleStates");
}
