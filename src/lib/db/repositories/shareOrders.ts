import type { Collection, Document } from "mongodb";
import type { ShareOrder } from "@/lib/db/types/corporation";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `shareOrders` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("shareOrders")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function shareOrdersCollection<TSchema extends Document = ShareOrder>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("shareOrders");
}
