import type { R2ArchiveLocation } from "@/lib/r2";
import type { Binary, Db, Document, ObjectId } from "mongodb";

export interface ActionLogArchive {
  _id: ObjectId;
  characterId: ObjectId;
  userId: ObjectId;
  characterName?: string;
  username?: string;
  countryId?: string;
  characterDeletedAt?: Date;
  firstId: ObjectId;
  lastId: ObjectId;
  firstAt: Date;
  lastAt: Date;
  key: Binary;
  location: R2ArchiveLocation;
  events: Document[];
}

export function actionLogArchivesCollection(db: Db) {
  return db.collection<ActionLogArchive>("actionLogArchives");
}

interface ActionArchiveReceipt {
  _id: ObjectId;
  expiresAt: Date;
  location: R2ArchiveLocation;
  deleting?: boolean;
}

export function actionArchiveReceiptsCollection(db: Db) {
  return db.collection<ActionArchiveReceipt>("actionArchiveReceipts");
}
