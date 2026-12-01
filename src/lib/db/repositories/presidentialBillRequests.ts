import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";
export function presidentialBillRequestsCollection<T extends Document = Document>(
  db: CollectionSource
): Collection<T> {
  return db.collection<T>("presidentialBillRequests");
}
