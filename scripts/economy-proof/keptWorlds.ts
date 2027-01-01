/**
 * Copies of the live world from past turns, one file each.
 *
 * A file is a run of records: one byte for the kind, then BSON. The last record counts
 * the documents, so a file cut short is never mistaken for a world.
 */
import {
  createReadStream,
  createWriteStream,
  existsSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdCompress, createZstdDecompress } from "node:zlib";
import { BSON, type Db, type Document, type IndexDescription } from "mongodb";
import { isProofDatabase } from "./rules/captureRules";
import { keptName, keptTurn, turnsToDrop } from "./rules/keptWorldRules";
import type { BuildOrderRow } from "./rules/pathRules";
import { folder } from "./store";

const HEADER = 0;
const COLLECTION = 1;
const DOCUMENT = 2;
const END = 3;

export interface KeptStamp {
  world: string;
  turn: number;
  capturedAt: string;
  id: string;
}

/** Orders under way when the copy was made. Later tables no longer list the finished ones. */
export interface KeptBuilds {
  builds: BuildOrderRow[];
  readAt: number;
}

export interface KeptHeader {
  stamp: KeptStamp;
  orders: KeptBuilds;
}

const fileOf = (turn: number) => path.join(folder("worlds"), keptName(turn));

export const keptTurns = () =>
  readdirSync(folder("worlds"))
    .map(keptTurn)
    .filter((turn) => turn !== null)
    .sort((a, b) => b - a);

const record = (kind: number, body: Document | Buffer) =>
  Buffer.concat([Buffer.from([kind]), Buffer.isBuffer(body) ? body : BSON.serialize(body)]);

/** Small documents are sent on together, which is far faster than one at a time. */
const BLOCK = 1 << 20;

async function* recordsOf(db: Db, header: KeptHeader) {
  let block: Buffer[] = [record(HEADER, { ...header })];
  let size = 0;
  let documents = 0;
  const names = (await db.listCollections({}, { nameOnly: true }).toArray())
    .filter((row) => row.type !== "view" && !row.name.startsWith("system."))
    .map((row) => row.name)
    .sort();
  for (const name of names) {
    const indexes = (await db.collection(name).indexes()).filter((index) => index.name !== "_id_");
    block.push(record(COLLECTION, { name, indexes }));
    // Raw bytes keep every number's stored type and skip decoding.
    const cursor = db.collection(name).find({}, { raw: true, batchSize: 2000 });
    for await (const row of cursor) {
      const body = record(DOCUMENT, row as unknown as Buffer);
      block.push(body);
      size += body.length;
      documents++;
      if (size > BLOCK) {
        yield Buffer.concat(block);
        block = [];
        size = 0;
      }
    }
  }
  block.push(record(END, { documents }));
  yield Buffer.concat(block);
}

/** Saves a cached world to a file, then lets go of copies that are no longer worth their space. */
export async function keepWorld(db: Db, header: KeptHeader): Promise<string> {
  const file = fileOf(header.stamp.turn);
  const partial = `${file}.${process.pid}.partial`;
  try {
    await pipeline(
      Readable.from(recordsOf(db, header), { objectMode: false }),
      createZstdCompress(),
      createWriteStream(partial, { mode: 0o600 })
    );
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  for (const turn of turnsToDrop(keptTurns())) rmSync(fileOf(turn), { force: true });
  return file;
}

async function* readRecords(file: string): AsyncGenerator<{ kind: number; body: Buffer }> {
  const source = createReadStream(file);
  const plain = createZstdDecompress();
  source.on("error", (error) => plain.destroy(error));
  let rest: Buffer = Buffer.alloc(0);
  try {
    for await (const part of source.pipe(plain)) {
      rest = rest.length > 0 ? Buffer.concat([rest, part as Buffer]) : (part as Buffer);
      let at = 0;
      while (rest.length - at >= 5) {
        const length = rest.readInt32LE(at + 1);
        if (rest.length - at - 1 < length) break;
        yield { kind: rest[at], body: rest.subarray(at + 1, at + 1 + length) };
        at += 1 + length;
      }
      rest = rest.subarray(at);
    }
  } finally {
    source.destroy();
    plain.destroy();
  }
}

export async function readKeptHeader(turn: number): Promise<KeptHeader> {
  const file = fileOf(turn);
  if (!existsSync(file))
    throw new Error(`No copy of turn ${turn} was kept. Kept turns: ${keptTurns().join(", ")}`);
  for await (const { kind, body } of readRecords(file))
    if (kind === HEADER) return BSON.deserialize(body) as KeptHeader;
    else break;
  throw new Error(`The copy of turn ${turn} cannot be read`);
}

/** Puts a kept world back into the local proof database server. */
export async function restoreWorld(turn: number, target: Db): Promise<KeptHeader> {
  if (!isProofDatabase(target.databaseName)) throw new Error("Not a proof world");
  const header = await readKeptHeader(turn);
  await target.dropDatabase();
  let name = "";
  let indexes: IndexDescription[] = [];
  let batch: Document[] = [];
  let bytes = 0;
  let documents = 0;
  let expected = -1;
  const flush = async () => {
    if (batch.length > 0) await target.collection(name).insertMany(batch, { ordered: false });
    documents += batch.length;
    batch = [];
    bytes = 0;
  };
  const finish = async () => {
    await flush();
    if (name && indexes.length > 0) await target.collection(name).createIndexes(indexes);
  };
  for await (const { kind, body } of readRecords(fileOf(turn))) {
    if (kind === DOCUMENT) {
      batch.push(BSON.deserialize(body, { promoteValues: false }));
      bytes += body.length;
      if (bytes > 8_000_000 || batch.length >= 5000) await flush();
    } else if (kind === COLLECTION) {
      await finish();
      const next = BSON.deserialize(body) as { name: string; indexes: Document[] };
      name = next.name;
      // Kept even when empty, so the copy holds exactly what the world held.
      await target.createCollection(name);
      indexes = next.indexes.map(({ v: _v, ns: _ns, ...index }) => index as IndexDescription);
    } else if (kind === END) {
      await finish();
      expected = Number(BSON.deserialize(body).documents);
    }
  }
  if (documents !== expected) {
    await target.dropDatabase();
    throw new Error(`The copy of turn ${turn} is cut short`);
  }
  return header;
}
