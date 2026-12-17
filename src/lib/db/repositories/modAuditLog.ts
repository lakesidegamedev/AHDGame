import type { Collection, Document } from "mongodb";
import type { ModAuditLogEntry } from "@/lib/db/types/modAuditLog";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `modAuditLog` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("modAuditLog")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function modAuditLogCollection<TSchema extends Document = ModAuditLogEntry>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("modAuditLog");
}
