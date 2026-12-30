import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

/** Typed handle on the `diplomaticMediations` collection. */
export function diplomaticMediationsCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("diplomaticMediations");
}
