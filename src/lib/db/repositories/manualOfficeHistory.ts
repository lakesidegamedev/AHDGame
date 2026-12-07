import type { Collection, Document } from "mongodb";
import type { ManualOfficeHistoryEntry } from "@/lib/db/types/manualOfficeHistory";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `manualOfficeHistory` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("manualOfficeHistory")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function manualOfficeHistoryCollection<TSchema extends Document = ManualOfficeHistoryEntry>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("manualOfficeHistory");
}
