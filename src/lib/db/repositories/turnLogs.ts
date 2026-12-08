import type { Collection, Document } from "mongodb";
import type { TurnLog } from "@/lib/db/types/turnLog";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `turnLogs` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("turnLogs")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function turnLogsCollection<TSchema extends Document = TurnLog>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("turnLogs");
}
