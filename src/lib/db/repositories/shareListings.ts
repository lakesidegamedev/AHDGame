import type { Collection, Document } from "mongodb";
import type { ShareListing } from "@/lib/db/types/shareListings";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `shareListings` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("shareListings")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function shareListingsCollection<TSchema extends Document = ShareListing>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("shareListings");
}
