import type { Collection, Document } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `gameState` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("gameState")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function gameStateCollection<TSchema extends Document = GameState>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("gameState");
}
