import type { Collection, Document } from "mongodb";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `centralBanks` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("centralBanks")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function centralBanksCollection<TSchema extends Document = CentralBank>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("centralBanks");
}
