import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip, gunzipSync } from "node:zlib";
import { BSON, Binary, type Db, type Document } from "mongodb";
import { readTurnValueSettlement, withTurnValueSettlement } from "./withTurnValueSettlement";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { unboundDb } from "@/lib/db/sessionDb";
import { runInLanes } from "./settlementLanes";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";

const CHUNK_SIZE = 1_000;
const CHUNK_ENCODED_BYTES = 15 * 1024 * 1024;
const compress = promisify(gzip);

interface FrozenBondInputChunk<T extends Document> {
  _id: string;
  values?: T[];
  compressedValues?: string | Buffer | Binary | { buffer: Record<string, number> };
}

function decodeChunkValues<T extends Document>(row: FrozenBondInputChunk<T>): T[] {
  if (row.compressedValues) {
    const encoded = row.compressedValues;
    const raw = gunzipSync(
      typeof encoded === "string"
        ? Buffer.from(encoded, "base64")
        : Buffer.isBuffer(encoded)
          ? encoded
          : encoded instanceof Binary
            ? encoded.buffer
            : Buffer.from(Object.values(encoded.buffer))
    );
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
  load: (db: Db) => Promise<T[]>,
  worldId?: string
): Promise<T[]> {
  const rootDb = unboundDb(db);
  const phase = `bond-input-${name}`;
  const previous = await readTurnValueSettlement<string[]>(rootDb, phase, turn, worldId);
  const world = previous.worldId;
  let keys = previous.result;
  if (!previous.applied) {
    const readStartedAt = performance.now();
    const values = await load(rootDb);
    recordPhaseSubstep(`load.frozenInput.${name}.read`, performance.now() - readStartedAt);
    const encodeStartedAt = performance.now();
    const offsets = Array.from({ length: Math.ceil(values.length / CHUNK_SIZE) }, (_, index) => ({
      index,
      start: index * CHUNK_SIZE,
    }));
    const chunks: Array<Document & { _id: string }> = [];
    await runInLanes(offsets, 4, async ({ start, index }) => {
      const raw = BSON.serialize({ values: values.slice(start, start + CHUNK_SIZE) });
      const compressed = await compress(raw, { level: 1 });
      if (compressed.length > CHUNK_ENCODED_BYTES)
        throw new Error("Frozen bond servicing chunk exceeds the storage limit");
      // A receipt must refer to one snapshot even when competing writers load different books.
      const hash = createHash("sha256").update(raw).digest("hex");
      chunks[index] = {
        _id: `bond-input:${world}:${name}:${turn}:${start}:${hash}`,
        kind: "frozen-bond-turn-input",
        currency: "MULTI",
        legs: [],
        projections: [],
        compressedValues: new Binary(compressed),
        turn,
        worldId: world,
      };
    });
    recordPhaseSubstep(`load.frozenInput.${name}.encode`, performance.now() - encodeStartedAt);
    if (chunks.length)
      await bankMoneyMovesCollection<Document & { _id: string }>(rootDb).bulkWrite(
        chunks.map(({ _id, ...chunk }) => ({
          updateOne: { filter: { _id }, update: { $setOnInsert: chunk }, upsert: true },
        })),
        { ordered: false, writeConcern: { w: "majority" } }
      );
    const candidateKeys = chunks.map((chunk) => chunk._id);
    keys = await withTurnValueSettlement(db, phase, turn, async () => candidateKeys, {
      sourceKey: String(turn),
      expectedWorldId: world,
    });
    if (keys === candidateKeys) return values;
  }
  if (!Array.isArray(keys)) throw new Error("Frozen bond servicing input requires reconciliation");
  if (keys.length === 0) return [];
  const chunks = await bankMoneyMovesCollection<FrozenBondInputChunk<T>>(rootDb)
    .find({ _id: { $in: keys } }, { projection: { compressedValues: 1, values: 1 } })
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
  apply: (db: Db, values: T[]) => Promise<unknown>,
  lanes = 1
): Promise<void> {
  const offsets = Array.from({ length: Math.ceil(values.length / 500) }, (_, index) => index * 500);
  await runInLanes(offsets, lanes, async (i) => {
    await withTurnValueSettlement(
      db,
      `bond-cash-${name}`,
      turn,
      async (tx) => {
        await apply(tx, values.slice(i, i + 500));
        return true;
      },
      { sourceKey: `${turn}:${i}` }
    );
  });
}
