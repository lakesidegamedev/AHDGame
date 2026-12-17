import type { Collection } from "mongodb";
import type { ForeignOperationsRestrictionRecord } from "../types/foreignOperationsRestriction";
import type { CollectionSource } from "./source";

export function foreignOperationsRestrictionsCollection(
  db: CollectionSource
): Collection<ForeignOperationsRestrictionRecord> {
  return db.collection<ForeignOperationsRestrictionRecord>("foreignOperationsRestrictions");
}
