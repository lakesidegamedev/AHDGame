import type { Collection, Document } from "mongodb";
import type { GovernorExecutiveOrder } from "@/lib/db/types/governorExecutiveOrder";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `governorExecutiveOrders` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("governorExecutiveOrders")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function governorExecutiveOrdersCollection<
  TSchema extends Document = GovernorExecutiveOrder,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("governorExecutiveOrders");
}
