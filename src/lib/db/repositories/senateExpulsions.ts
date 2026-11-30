import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

export function senateExpulsionsCollection<T extends Document>(
  db: CollectionSource
): Collection<T> {
  return db.collection<T>("senateExpulsions");
}
