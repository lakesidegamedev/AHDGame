import type { Collection, Document } from "mongodb";

import type { CollectionSource } from "./source";

/**
 * Typed handle on the `stimulusCheckPrograms` collection. Tracks enacted
 * legislative stimulus check programs and their per-turn disbursements, kept
 * strictly separate from crisis stimulus collections.
 */
export function stimulusCheckProgramsCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("stimulusCheckPrograms");
}
