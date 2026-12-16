import type { Collection, Document } from "mongodb";
import type { WikiTemplate } from "@/lib/db/types/wikiTemplate";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `wikiTemplates` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("wikiTemplates")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function wikiTemplatesCollection<TSchema extends Document = WikiTemplate>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("wikiTemplates");
}
