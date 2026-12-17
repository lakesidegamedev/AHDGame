import type { Collection, Document } from "mongodb";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `commodityPrices` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("commodityPrices")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function commodityPricesCollection<TSchema extends Document = CommodityPrice>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("commodityPrices");
}
