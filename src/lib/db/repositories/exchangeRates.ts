import type { Collection, Document } from "mongodb";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `exchangeRates` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("exchangeRates")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function exchangeRatesCollection<TSchema extends Document = ExchangeRate>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("exchangeRates");
}
