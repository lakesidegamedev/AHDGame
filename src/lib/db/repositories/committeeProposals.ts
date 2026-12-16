import type { Collection, Document } from "mongodb";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `committeeProposals` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("committeeProposals")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function committeeProposalsCollection<TSchema extends Document = CommitteeProposal>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("committeeProposals");
}
