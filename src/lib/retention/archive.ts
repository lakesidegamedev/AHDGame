/**
 * Stream a set of Mongo documents to Cloudflare R2 as gzipped NDJSON, in
 * bounded batches so we never hold a whole collection in memory.
 */
import { createHash } from "node:crypto";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import type { Db, Document, Sort } from "mongodb";
import type { RetentionCollection } from "./policy";
import { EJSON } from "bson";
import { uploadVerifiedArchive } from "@/lib/r2";

const compress = promisify(gzip);
const BATCH_SIZE = 5000;
const BOUNDED_BATCH_SIZE = 512;
const BOUNDED_PART_BYTES = 4_000_000;
export const ARCHIVE_DELETE_BATCH_SIZE = 100;

export interface ArchiveResult {
  archivedCount: number;
  parts: number;
  bytes: number;
  keys: string[];
}

/**
 * Archive every document matching `filter` from `collection` to R2. Uploads
 * are verified before invoking any callback that can delete source rows.
 */
export async function archiveDocs(
  params: {
    db: Db;
    dbName: string;
    collection: RetentionCollection;
    filter: Document;
    cutoff: number | Date;
    maxRows?: number;
    sort?: Sort;
    onCandidate?: (snapshot: Document) => void;
    onVerifiedPart?: (key: string, rowCount: number) => void | Promise<void>;
    onArchivedBatch?: (snapshots: Document[], key: string) => Promise<void>;
  } & ({ stamp: string; worldId?: never } | { stamp?: never; worldId: string })
): Promise<ArchiveResult> {
  const { db, dbName, collection, filter, cutoff, stamp, maxRows, worldId } = params;
  const range = cutoff instanceof Date ? `date-lt-${cutoff.getTime()}` : `turn-lt-${cutoff}`;
  const prefix = `retention/${dbName}/${collection}`;

  const col = db.collection<Document>(collection);
  const rows = col.find(filter, {
    promoteValues: false,
    bsonRegExp: true,
    ...(maxRows === undefined ? {} : { maxTimeMS: 30_000 }),
  });
  if (params.sort) rows.sort(params.sort);
  const cursor =
    maxRows === undefined
      ? rows.batchSize(BATCH_SIZE)
      : rows.limit(maxRows).batchSize(BOUNDED_BATCH_SIZE);
  let batch: string[] = [];
  let batchBytes = 0;
  let part = 0;
  let archivedCount = 0;
  let bytes = 0;
  const keys: string[] = [];

  const flush = async () => {
    if (batch.length === 0) return;
    const body = Buffer.from(batch.join("\n") + "\n", "utf8");
    const gz = await compress(body);
    const key =
      worldId === undefined
        ? `${prefix}/${range}-${stamp}-part-${String(part).padStart(4, "0")}.ndjson.gz`
        : `${prefix}/world-${encodeURIComponent(worldId)}/sha256-${createHash("sha256").update(body).digest("hex")}.ndjson.gz`;
    await uploadVerifiedArchive(key, gz);
    archivedCount += batch.length;
    keys.push(key);
    bytes += gz.length;
    part += 1;
    await params.onVerifiedPart?.(key, batch.length);
    if (params.onArchivedBatch) {
      for (let offset = 0; offset < batch.length; offset += ARCHIVE_DELETE_BATCH_SIZE) {
        await params.onArchivedBatch(
          batch
            .slice(offset, offset + ARCHIVE_DELETE_BATCH_SIZE)
            .map((line) => EJSON.parse(line, { relaxed: false })),
          key
        );
      }
    }
    batch = [];
    batchBytes = 0;
  };

  for await (const doc of cursor) {
    params.onCandidate?.(doc);
    // Canonical Extended JSON preserves BSON types exactly (ObjectId, Date,
    // Decimal128, Long) so archived financial rows are losslessly recoverable.
    const line = EJSON.stringify(doc, { relaxed: false });
    const rowBytes = Buffer.byteLength(line) + 1;
    if (batchBytes + rowBytes > BOUNDED_PART_BYTES) await flush();
    batchBytes += rowBytes;
    batch.push(line);
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();

  return { archivedCount, parts: part, bytes, keys };
}
