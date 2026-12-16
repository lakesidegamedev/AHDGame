import type { Collection, Document } from "mongodb";
import type { CorporationPrivatizationVote } from "@/lib/db/types/corporationPrivatizationVote";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `corporationPrivatizationVotes` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("corporationPrivatizationVotes")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function corporationPrivatizationVotesCollection<
  TSchema extends Document = CorporationPrivatizationVote,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("corporationPrivatizationVotes");
}
