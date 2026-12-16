import type { Collection, Document } from "mongodb";
import type { CurrencyOrder } from "@/lib/db/types/currencyOrder";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `currencyOrders` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("currencyOrders")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function currencyOrdersCollection<TSchema extends Document = CurrencyOrder>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("currencyOrders");
}
