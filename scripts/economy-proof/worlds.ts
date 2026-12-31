/** Copies worlds in and out of the local proof database server. */
import { BSON, type Db, type Document, type IndexDescription, type MongoClient } from "mongodb";
import { isProofDatabase, planCollectionCopy } from "./rules/captureRules";

async function inLanes<T>(items: readonly T[], lanes: number, run: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
    })
  );
}

async function collectionNames(db: Db): Promise<string[]> {
  const rows = await db.listCollections({}, { nameOnly: true }).toArray();
  return rows
    .filter((row) => row.type !== "view" && !row.name.startsWith("system."))
    .map((row) => row.name);
}

async function copyIndexes(source: Db, target: Db, name: string) {
  const indexes = (await source.collection(name).indexes()).filter(
    (index) => index.name !== "_id_"
  );
  if (indexes.length === 0) return;
  const specs = indexes.map((index) => {
    const spec: Document = { ...index };
    delete spec.v;
    delete spec.ns;
    return spec as IndexDescription;
  });
  await target.collection(name).createIndexes(specs);
}

export interface CaptureSummary {
  turn: number;
  worldEpoch: string;
  collections: number;
  documents: number;
  megabytes: number;
}

async function readClock(db: Db) {
  const state = await db
    .collection("gameState")
    .findOne(
      { _id: "current" as never },
      { projection: { currentTurn: 1, isProcessing: 1, worldEpochId: 1 } }
    );
  if (!state) throw new Error("The source world has no game clock");
  return {
    turn: Number(state.currentTurn),
    processing: state.isProcessing === true,
    worldEpoch: String(state.worldEpochId ?? ""),
  };
}

/** Reads the economy's state between two turns. The source is never written. */
export async function captureWorld(source: Db, target: Db): Promise<CaptureSummary> {
  if (!isProofDatabase(target.databaseName)) throw new Error("Capture target is not a proof world");
  const before = await readClock(source);
  if (before.processing)
    throw new Error("The source world is processing a turn. Try again after it");
  await target.dropDatabase();
  let documents = 0;
  let bytes = 0;
  let collections = 0;
  const sized = await Promise.all(
    (await collectionNames(source)).map(async (name) => {
      const [stats] = await source
        .collection(name)
        .aggregate<{ storageStats: { size: number } }>([{ $collStats: { storageStats: {} } }])
        .toArray();
      return { name, size: stats?.storageStats.size ?? 0 };
    })
  );
  // Largest first, so the last lane is not left alone with the biggest collection.
  sized.sort((a, b) => b.size - a.size);
  await inLanes(sized, 12, async ({ name, size }) => {
    const plan = planCollectionCopy(name, size, before.turn);
    if (plan.mode === "skip") return;
    const filter = plan.mode === "recent" ? { turn: { $gte: plan.fromTurn } } : {};
    const cursor = source.collection(name).find(filter, {
      // Keep every number's stored type: a proof world must hold what the source holds.
      promoteValues: false,
      batchSize: 2000,
      readPreference: "secondaryPreferred",
    });
    let batch: Document[] = [];
    let batchBytes = 0;
    const flush = async () => {
      if (batch.length === 0) return;
      await target.collection(name).insertMany(batch, { ordered: false });
      documents += batch.length;
      bytes += batchBytes;
      batch = [];
      batchBytes = 0;
    };
    for await (const row of cursor) {
      batch.push(row);
      batchBytes += BSON.calculateObjectSize(row);
      if (batchBytes > 12_000_000 || batch.length >= 5000) await flush();
    }
    await flush();
    await copyIndexes(source, target, name);
    collections++;
  });
  const after = await readClock(source);
  if (after.processing || after.turn !== before.turn) {
    await target.dropDatabase();
    throw new Error("A turn started during the capture. Nothing was kept");
  }
  return {
    turn: before.turn,
    worldEpoch: before.worldEpoch,
    collections,
    documents,
    megabytes: Math.round(bytes / 1e6),
  };
}

/** Gives one proof run its own copy of a cached world, inside the local server. */
export async function cloneWorld(client: MongoClient, from: string, to: string): Promise<void> {
  if (!isProofDatabase(from) || !isProofDatabase(to) || from === to)
    throw new Error("Proof runs copy one proof world to another");
  const source = client.db(from);
  const target = client.db(to);
  await target.dropDatabase();
  await inLanes(await collectionNames(source), 6, async (name) => {
    await source
      .collection(name)
      .aggregate([{ $match: {} }, { $out: { db: to, coll: name } }])
      .toArray();
    await copyIndexes(source, target, name);
  });
}
