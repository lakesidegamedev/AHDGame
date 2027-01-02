import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import { BSON, Binary, type Db, type Document } from "mongodb";
import { readTurnValueSettlement, withTurnValueSettlement } from "./withTurnValueSettlement";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { unboundDb } from "@/lib/db/sessionDb";
import { runInLanes } from "./settlementLanes";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";

const CHUNK_SIZE = 1_000;
const CHUNK_ENCODED_BYTES = 15 * 1024 * 1024;
const compress = promisify(gzip);
const decompress = promisify(gunzip);

interface FrozenBondInputChunk<T extends Document> {
  _id: string;
  values?: T[];
  compressedValues?: string | Buffer | Binary | { buffer: Record<string, number> };
}

async function decodeChunkValues<T extends Document>(row: FrozenBondInputChunk<T>): Promise<T[]> {
  if (row.compressedValues) {
    const encoded = row.compressedValues;
    const raw = await decompress(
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
  worldId?: string,
  onLoaded?: (values: T[]) => void
): Promise<T[]> {
  const rootDb = unboundDb(db);
  const phase = `bond-input-${name}`;
  const previous = await readTurnValueSettlement<string[]>(rootDb, phase, turn, worldId);
  const world = previous.worldId;
  let keys = previous.result;
  if (!previous.applied) {
    const readStartedAt = performance.now();
    const values = await load(rootDb);
    onLoaded?.(values);
    recordPhaseSubstep(`load.frozenInput.${name}.read`, performance.now() - readStartedAt);
    const encodeStartedAt = performance.now();
    const offsets = Array.from({ length: Math.ceil(values.length / CHUNK_SIZE) }, (_, index) => ({
      index,
      start: index * CHUNK_SIZE,
    }));
    const groups: Array<Array<Document & { _id: string }>> = [];
    const encode = async (rows: T[], start: number): Promise<Array<Document & { _id: string }>> => {
      const splitChunk = async () => {
        if (rows.length === 1)
          throw new Error("Frozen bond servicing chunk exceeds the storage limit");
        const split = Math.floor(rows.length / 2);
        return [
          ...(await encode(rows.slice(0, split), start)),
          ...(await encode(rows.slice(split), start + split)),
        ];
      };
      let raw: Uint8Array;
      try {
        raw = BSON.serialize({ values: rows });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return splitChunk();
      }
      if (raw.length >= 17 * 1024 * 1024) return splitChunk();
      const compressed = await compress(raw, { level: 1 });
      if (compressed.length > CHUNK_ENCODED_BYTES) return splitChunk();
      const hash = createHash("sha256").update(raw).digest("hex");
      return [
        {
          _id: `bond-input:${world}:${name}:${turn}:${start}:${hash}`,
          kind: "frozen-bond-turn-input",
          currency: "MULTI",
          legs: [],
          projections: [],
          compressedValues: new Binary(compressed),
          turn,
          worldId: world,
        },
      ];
    };
    await runInLanes(offsets, 12, async ({ start, index }) => {
      groups[index] = await encode(values.slice(start, start + CHUNK_SIZE), start);
    });
    const chunks = groups.flat();
    recordPhaseSubstep(`load.frozenInput.${name}.encode`, performance.now() - encodeStartedAt);
    if (chunks.length) {
      const bulkWriteStartedAt = performance.now();
      await bankMoneyMovesCollection<Document & { _id: string }>(rootDb).bulkWrite(
        chunks.map(({ _id, ...chunk }) => ({
          updateOne: { filter: { _id }, update: { $setOnInsert: chunk }, upsert: true },
        })),
        { ordered: false, writeConcern: { w: "majority" } }
      );
      recordPhaseSubstep(
        `load.frozenInput.${name}.bulkWrite`,
        performance.now() - bulkWriteStartedAt
      );
    }
    const candidateKeys = chunks.map((chunk) => chunk._id);
    const settleStartedAt = performance.now();
    keys = await withTurnValueSettlement(db, phase, turn, async () => candidateKeys, {
      sourceKey: String(turn),
      expectedWorldId: world,
    });
    recordPhaseSubstep(`load.frozenInput.${name}.settle`, performance.now() - settleStartedAt);
    if (keys === candidateKeys) return values;
  }
  if (!Array.isArray(keys)) throw new Error("Frozen bond servicing input requires reconciliation");
  if (keys.length === 0) return [];
  const decodeStartedAt = performance.now();
  const chunks = await bankMoneyMovesCollection<FrozenBondInputChunk<T>>(rootDb)
    .find({ _id: { $in: keys } }, { projection: { compressedValues: 1, values: 1 } })
    .toArray();
  const byKey = new Map(chunks.map((row) => [row._id, row]));
  const decoded = await Promise.all(
    keys.map((key) => {
      const row = byKey.get(key);
      if (!row) throw new Error("Frozen bond servicing input requires reconciliation");
      return decodeChunkValues(row);
    })
  );
  recordPhaseSubstep(`load.frozenInput.${name}.decode`, performance.now() - decodeStartedAt);
  return decoded.flat();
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
