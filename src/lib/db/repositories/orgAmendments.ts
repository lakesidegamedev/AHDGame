import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

/** Typed handle on the `orgAmendments` collection. */
export function orgAmendmentsCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("orgAmendments");
}
