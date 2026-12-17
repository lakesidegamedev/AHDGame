import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

interface StoredReferendumRow extends Document {
  _id: string;
}

export function germanPeacefulReferendumsCollection<
  TSchema extends StoredReferendumRow = StoredReferendumRow,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("germanPeacefulReferendums");
}
