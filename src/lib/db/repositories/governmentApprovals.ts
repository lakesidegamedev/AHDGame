import type { Collection, Document } from "mongodb";
import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `governmentApprovals` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("governmentApprovals")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function governmentApprovalsCollection<TSchema extends Document = GovernmentApproval>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("governmentApprovals");
}
