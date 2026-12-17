import type { Collection, Document } from "mongodb";
import type { PortfolioHistory } from "@/lib/db/types/portfolioHistory";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `portfolioHistory` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("portfolioHistory")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function portfolioHistoryCollection<TSchema extends Document = PortfolioHistory>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("portfolioHistory");
}
