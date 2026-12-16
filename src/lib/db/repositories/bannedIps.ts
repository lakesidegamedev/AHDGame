import type { Collection, Document } from "mongodb";
import type { BannedIp } from "@/lib/db/types/bannedIp";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `bannedIps` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("bannedIps")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function bannedIpsCollection<TSchema extends Document = BannedIp>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("bannedIps");
}
