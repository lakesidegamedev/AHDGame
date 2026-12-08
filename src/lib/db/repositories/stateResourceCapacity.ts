import type { Collection, Document } from "mongodb";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `stateResourceCapacity` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("stateResourceCapacity")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function stateResourceCapacityCollection<TSchema extends Document = StateResourceCapacity>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("stateResourceCapacity");
}
