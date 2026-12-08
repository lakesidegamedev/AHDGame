import type { Collection, Document } from "mongodb";
import type { PartyMembershipEvent } from "@/lib/db/types/partyMembershipEvent";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `partyMembershipEvents` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("partyMembershipEvents")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function partyMembershipEventsCollection<TSchema extends Document = PartyMembershipEvent>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("partyMembershipEvents");
}
