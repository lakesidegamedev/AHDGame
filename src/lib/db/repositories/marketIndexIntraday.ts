import type { Collection, Document } from "mongodb";
import type { MarketIndexIntraday } from "@/lib/db/types/marketIndexIntraday";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `marketIndexIntraday` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("marketIndexIntraday")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function marketIndexIntradayCollection<TSchema extends Document = MarketIndexIntraday>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("marketIndexIntraday");
}
