import type { Collection, Document } from "mongodb";
import type { RegionalBudget } from "@/lib/db/types/regionalBudget";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `regionalBudgets` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("regionalBudgets")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function regionalBudgetsCollection<TSchema extends Document = RegionalBudget>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("regionalBudgets");
}
