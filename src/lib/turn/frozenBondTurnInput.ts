import { gzipSync, gunzipSync } from "node:zlib";
import { BSON, type Db, type Document } from "mongodb";
import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

const CHUNK_SIZE = 500;

interface FrozenBondInputChunk<T extends Document> {
  _id: string;
  values?: T[];
  compressedValues?: string | InstanceType<typeof BSON.Binary> | Uint8Array;
}

function decodeChunkValues<T extends Document>(row: FrozenBondInputChunk<T>): T[] {
  const cv = row.compressedValues;
  if (cv !== undefined && cv !== null) {
    let rawBytes: Buffer;
    if (typeof cv === "string") {
      rawBytes = Buffer.from(cv, "base64");
    } else if (cv instanceof Uint8Array) {
      rawBytes = Buffer.from(cv.buffer, cv.byteOffset, cv.byteLength);
    } else {
      rawBytes = Buffer.from(cv.buffer.buffer, cv.buffer.byteOffset, cv.length());
    }
    const raw = gunzipSync(rawBytes);
    const parsed = BSON.deserialize(raw) as { values?: T[] };
    return parsed.values ?? [];
  }
  return row.values ?? [];
}

/** Retain original servicing claims without putting the entire book in one BSON document. */
export async function frozenBondTurnInput<T extends Document>(
  db: Db,
  name: string,
  turn: number,
  load: (db: Db) => Promise<T[]>
): Promise<T[]> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { resetWorldId: 1, worldEpochId: 1 } }
  );
  const world = String(state?.resetWorldId ?? state?.worldEpochId ?? "legacy");
  let loadedNow: T[] | undefined;
  const keys = await withTurnValueSettlement(
    db,
    `bond-input-${name}`,
    turn,
    async (tx) => {
      const values = await load(tx);
      loadedNow = values;
      const keys: string[] = [];
      const chunks: Array<Document & { _id: string }> = [];
      for (let i = 0; i < values.length; i += CHUNK_SIZE) {
        const key = `bond-input:${world}:${name}:${turn}:${i}`;
        keys.push(key);
        const slice = values.slice(i, i + CHUNK_SIZE);
        const compressedValues = new BSON.Binary(
          gzipSync(BSON.serialize({ values: slice }), {
            level: 1,
          })
        );
        chunks.push({
          _id: key,
          kind: "frozen-bond-turn-input",
          currency: "MULTI",
          legs: [],
          projections: [],
          compressedValues,
          turn,
          worldId: world,
        });
      }
      if (chunks.length)
        await bankMoneyMovesCollection<Document & { _id: string }>(tx).insertMany(chunks, {
          ordered: false,
        });
      return keys;
    },
    { sourceKey: String(turn), expectedWorldId: world }
  );
  if (!keys.length) return [];
  if (loadedNow !== undefined) return loadedNow;
  const chunks = await bankMoneyMovesCollection<FrozenBondInputChunk<T>>(db)
    .find({ _id: { $in: keys } })
    .toArray();
  const byKey = new Map(chunks.map((row) => [row._id, row]));
  return keys.flatMap((key) => {
    const row = byKey.get(key);
    if (!row) throw new Error("Frozen bond servicing input requires reconciliation");
    return decodeChunkValues(row);
  });
}

/** Commit a bounded raw cash batch and its replay proof in the same transaction. */
export async function settleBondTurnBatches<T>(
  db: Db,
  name: string,
  turn: number,
  values: readonly T[],
  apply: (db: Db, values: T[]) => Promise<unknown>
): Promise<void> {
  for (let i = 0; i < values.length; i += 100)
    await withTurnValueSettlement(
      db,
      `bond-cash-${name}`,
      turn,
      async (tx) => {
        await apply(tx, values.slice(i, i + 100));
        return true;
      },
      { sourceKey: `${turn}:${i}` }
    );
}
