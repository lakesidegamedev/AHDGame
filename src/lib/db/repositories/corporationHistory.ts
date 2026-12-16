import type { Collection, Document } from "mongodb";
import type { CorporationHistory } from "@/lib/db/types/corporationHistory";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `corporationHistory` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("corporationHistory")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function corporationHistoryCollection<TSchema extends Document = CorporationHistory>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("corporationHistory");
}
