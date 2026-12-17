import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

export function japanSupremeCourtCollection<TSchema extends Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("japanSupremeCourt");
}
