import type { Collection, Document } from "mongodb";
import type { CharacterStateOrg } from "@/lib/db/types/characterStateOrg";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `characterStateOrg` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("characterStateOrg")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function characterStateOrgCollection<TSchema extends Document = CharacterStateOrg>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("characterStateOrg");
}
