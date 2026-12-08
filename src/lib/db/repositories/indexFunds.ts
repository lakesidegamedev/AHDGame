import type { Collection, Document } from "mongodb";
import type { IndexFund } from "@/lib/db/types/indexFund";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `indexFunds` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("indexFunds")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function indexFundsCollection<TSchema extends Document = IndexFund>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("indexFunds");
}
