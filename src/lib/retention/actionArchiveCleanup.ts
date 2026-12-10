import type { Db } from "mongodb";
import { actionArchiveReceiptsCollection } from "@/lib/db/repositories/actionLogArchives";
import { deleteRetentionArchiveObjects } from "@/lib/r2";
import { actionArchiveKey } from "./actionLogs";

export async function cleanActionArchiveObjects(db: Db, now = new Date()): Promise<number> {
  const receipts = actionArchiveReceiptsCollection(db);
  const expired = await receipts
    .find({ expiresAt: { $lte: now } }, { projection: { _id: 1 } })
    .sort({ expiresAt: 1, _id: 1 })
    .limit(256)
    .toArray();
  if (expired.length === 0) return 0;

  const filter = { _id: { $in: expired.map(({ _id }) => _id) }, expiresAt: { $lte: now } };
  await receipts.updateMany(filter, { $set: { deleting: true } });
  const marked = await receipts
    .find({ ...filter, deleting: true }, { projection: { _id: 1 } })
    .toArray();
  await deleteRetentionArchiveObjects(
    marked.map(({ _id }) => actionArchiveKey(db.databaseName, _id))
  );
  await receipts.deleteMany({ _id: { $in: marked.map(({ _id }) => _id) }, deleting: true });
  return marked.length;
}
