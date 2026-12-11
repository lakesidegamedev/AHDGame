import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { Binary, BSON, ObjectId, type Db, type Document, type Filter } from "mongodb";
import { retentionConfig } from "@/lib/config/retention";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { actionLogsCollection } from "@/lib/db/repositories/actionLogs";
import {
  actionArchiveReceiptsCollection,
  actionLogArchivesCollection,
  type ActionLogArchive,
} from "@/lib/db/repositories/actionLogArchives";
import { retentionArchiveLocation, uploadVerifiedArchive, type R2ArchiveLocation } from "@/lib/r2";
import { buildArchivedDeletionFilter } from "./rules/archivedDeletionFilter";

const MIN_AGE_MS = 30 * 86_400_000;
const PART_ROWS = 128;
const MAX_ACTION_ROW_BYTES = 4096;
const PART_MIN_ROWS = 8;
const IDENTITY = ["characterName", "username", "countryId", "characterDeletedAt"] as const;
const RESULT = ["success", "fundsChange", "politicalInfluenceChange", "message"] as const;

export function actionArchiveKey(databaseName: string, part: ObjectId): string {
  return `retention/${databaseName}/actionLogs/${part.toHexString()}.bson.gz.aes-gcm`;
}

export function actionArchiveWitnessKey(key: string): string {
  return `${key}.commit`;
}

export function actionArchiveWitnessLocation(location: R2ArchiveLocation): R2ArchiveLocation {
  return { ...location, key: actionArchiveWitnessKey(location.key) };
}

function encryptPart(rows: Document[], key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const payload = gzipSync(BSON.serialize({ rows }));
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

/** Recover the exact BSON payload with the descriptor from the matching database backup. */
export function decodeActionArchive(payload: Buffer, key: Binary): Document[] {
  const decipher = createDecipheriv("aes-256-gcm", key.buffer, payload.subarray(0, 12));
  decipher.setAuthTag(payload.subarray(12, 28));
  const compressed = Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]);
  return BSON.deserialize(gunzipSync(compressed), { promoteValues: false }).rows;
}

function pick(row: Document, fields: readonly string[]): Document {
  return Object.fromEntries(
    fields.filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]])
  );
}

export async function archiveOldActionLogs(
  db: Db,
  opts: { cutoff: number; now: number; dryRun: boolean }
) {
  const filter: Filter<Document> = {
    _id: { $type: "objectId" },
    characterId: { $type: "objectId" },
    userId: { $type: "objectId" },
    result: { $type: "object" },
    $expr: { $lte: [{ $bsonSize: "$$ROOT" }, MAX_ACTION_ROW_BYTES] },
    createdAt: { $lt: new Date(opts.now - MIN_AGE_MS) },
    turn: { $lt: opts.cutoff },
  };
  if (opts.cutoff <= 0)
    return {
      candidates: 0,
      deleted: 0,
      actionArchiveKeys: [],
      reclaimedBytes: 0,
      comparisonDeferred: 0,
    };
  const raw = actionLogsCollection<Document>(db);
  const rowLimit = retentionConfig.actionLogRowsPerPass();
  const groups = await raw
    .aggregate<{ _id: Document }>(
      [
        { $match: filter },
        {
          $group: {
            _id: {
              characterId: "$characterId",
              userId: "$userId",
              ...Object.fromEntries(IDENTITY.map((name) => [name, `$${name}`])),
            },
            count: { $sum: 1 },
            oldest: { $min: "$_id" },
          },
        },
        { $match: { count: { $gte: PART_MIN_ROWS } } },
        { $sort: { oldest: 1 } },
        { $limit: Math.max(1, Math.ceil(rowLimit / PART_ROWS)) },
      ],
      { maxTimeMS: 30_000 }
    )
    .toArray();
  const candidates = groups.length
    ? await raw
        .find(
          {
            ...filter,
            $or: groups.map(({ _id }) => ({
              ..._id,
              ...Object.fromEntries(
                IDENTITY.map((name) => [
                  name,
                  !Object.hasOwn(_id, name)
                    ? { $exists: false }
                    : _id[name] === null
                      ? { $type: "null" }
                      : _id[name],
                ])
              ),
            })),
          },
          { promoteValues: false }
        )
        .sort({ _id: 1 })
        .limit(rowLimit)
        .batchSize(PART_ROWS)
        .maxTimeMS(30_000)
        .toArray()
    : [];
  const groupsByIdentity = new Map<string, Document[]>();
  for (const row of candidates) {
    const id = Buffer.from(
      BSON.serialize({
        characterId: row.characterId,
        userId: row.userId,
        ...pick(row, IDENTITY),
      })
    ).toString("base64");
    const rows = groupsByIdentity.get(id) ?? [];
    rows.push(row);
    groupsByIdentity.set(id, rows);
  }
  const actionArchiveKeys: string[] = [];
  let deleted = 0;
  let eligible = 0;
  let reclaimedBytes = 0;
  let comparisonDeferred = 0;
  for (const rows of groupsByIdentity.values()) {
    for (let offset = 0; offset < rows.length; offset += PART_ROWS) {
      const candidates = rows.slice(offset, offset + PART_ROWS);
      if (candidates.length < PART_MIN_ROWS) continue;
      eligible += candidates.length;
      if (opts.dryRun) continue;

      const comparison = buildArchivedDeletionFilter(filter, candidates);
      const part = comparison.includedSnapshots;
      comparisonDeferred += comparison.deferredCount;
      if (part.length < PART_MIN_ROWS) {
        comparisonDeferred += part.length;
        continue;
      }
      const bytes = part.reduce((total, row) => total + BSON.calculateObjectSize(row), 0);
      const identity = part[0];
      const dates = part.map((row) => row.createdAt.getTime());
      const id = new ObjectId();
      const key = randomBytes(32);
      const manifest: Omit<ActionLogArchive, "location"> = {
        _id: id,
        characterId: identity.characterId,
        userId: identity.userId,
        ...pick(identity, IDENTITY),
        firstId: part[0]._id,
        lastId: part[part.length - 1]._id,
        firstAt: new Date(Math.min(...dates)),
        lastAt: new Date(Math.max(...dates)),
        key: new Binary(key),
        events: part.map((row) => ({
          ...pick(row, ["_id", "createdAt", "turn", "actionType", "actionCost"]),
          result: pick(row.result, RESULT),
        })),
      };
      const published = await publishActionArchivePart(db, comparison.filter, part, manifest, key);
      deleted += part.length;
      reclaimedBytes += bytes - published.packedBytes;
      actionArchiveKeys.push(published.objectKey);
    }
  }
  return { candidates: eligible, deleted, actionArchiveKeys, reclaimedBytes, comparisonDeferred };
}

async function publishActionArchivePart(
  db: Db,
  filter: Document,
  part: Document[],
  descriptor: Omit<ActionLogArchive, "location">,
  key: Buffer
) {
  const id = descriptor._id;
  const objectKey = actionArchiveKey(db.databaseName, id);
  const location = retentionArchiveLocation(objectKey);
  const manifest: ActionLogArchive = { ...descriptor, location };
  const receipts = actionArchiveReceiptsCollection(db);
  await receipts.insertOne({
    _id: id,
    location,
    expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
  });
  await uploadVerifiedArchive(
    objectKey,
    encryptPart(part, key),
    "application/octet-stream",
    location
  );
  // Publish the commit witness first. A restored older database may still show this receipt.
  await uploadVerifiedArchive(
    actionArchiveWitnessKey(objectKey),
    Buffer.from("action-archive-commit-v1"),
    "text/plain",
    actionArchiveWitnessLocation(location)
  );
  await runRequiredTransaction(
    async (session) => {
      const receipt = await receipts.deleteOne(
        { _id: id, expiresAt: { $gt: new Date() }, deleting: { $ne: true } },
        { session }
      );
      if (receipt.deletedCount !== 1) throw new Error("Action log archive reservation expired");
      const result = await actionLogsCollection<Document>(db).deleteMany(filter, { session });
      if (result.deletedCount !== part.length)
        throw new Error("Action log batch changed during archival");
      await actionLogArchivesCollection(db).insertOne(manifest, { session });
    },
    { client: db.client }
  );
  return { objectKey, packedBytes: BSON.calculateObjectSize(manifest) };
}
