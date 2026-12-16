import type { Db } from "mongodb";
import { actionArchiveReceiptsCollection } from "@/lib/db/repositories/actionLogArchives";
import {
  deleteRetentionArchiveObjects,
  hasRetentionCommitWitness,
  retentionArchiveLocation,
} from "@/lib/r2";
import {
  actionArchiveKey,
  actionArchiveWitnessKey,
  actionArchiveWitnessLocation,
} from "./actionLogs";

export async function cleanActionArchiveObjects(db: Db, now = new Date()): Promise<number> {
  const receipts = actionArchiveReceiptsCollection(db);
  const namespace = retentionArchiveLocation(`retention/${db.databaseName}/actionLogs/`);
  const expired = await receipts
    .find(
      {
        expiresAt: { $lte: now },
        "location.endpoint": namespace.endpoint,
        "location.bucket": namespace.bucket,
        "location.key": { $gte: namespace.key, $lt: namespace.key + "\uffff" },
      },
      { projection: { _id: 1 } }
    )
    .sort({ expiresAt: 1, _id: 1 })
    .limit(256)
    .toArray();
  if (expired.length === 0) return 0;

  const filter = { _id: { $in: expired.map(({ _id }) => _id) }, expiresAt: { $lte: now } };
  await receipts.updateMany(filter, { $set: { deleting: true } });
  const marked = await receipts.find({ ...filter, deleting: true }).toArray();
  const abandoned = [];
  for (const { _id, location } of marked) {
    const key = actionArchiveKey(db.databaseName, _id);
    if (
      !(await hasRetentionCommitWitness(
        actionArchiveWitnessKey(key),
        actionArchiveWitnessLocation(location)
      ))
    ) {
      abandoned.push({ key, expected: location });
    }
  }
  await deleteRetentionArchiveObjects(abandoned);
  await receipts.deleteMany({ _id: { $in: marked.map(({ _id }) => _id) }, deleting: true });
  return abandoned.length;
}
