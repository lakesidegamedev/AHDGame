import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

/** Typed handle on the `diplomaticThreads` collection. */
export function diplomaticThreadsCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("diplomaticThreads");
}
