import type { Collection, Document } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `characters` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("characters")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function charactersCollection<TSchema extends Document = Character>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("characters");
}
