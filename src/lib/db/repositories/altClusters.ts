import type { Collection, Document } from "mongodb";
import type { AltCluster } from "@/lib/db/types/altDetection";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `altClusters` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("altClusters")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function altClustersCollection<TSchema extends Document = AltCluster>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("altClusters");
}
