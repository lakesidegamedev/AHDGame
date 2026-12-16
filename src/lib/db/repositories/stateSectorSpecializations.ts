import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

export function stateSectorSpecializationsCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("stateSectorSpecializations");
}
