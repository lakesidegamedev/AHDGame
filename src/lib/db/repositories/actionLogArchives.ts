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
  events: Document[];
}

export function actionLogArchivesCollection(db: Db) {
  return db.collection<ActionLogArchive>("actionLogArchives");
}

interface ActionArchiveReceipt {
  _id: ObjectId;
  expiresAt: Date;
  deleting?: boolean;
}

export function actionArchiveReceiptsCollection(db: Db) {
  return db.collection<ActionArchiveReceipt>("actionArchiveReceipts");
}
