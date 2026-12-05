import { promisify } from "node:util";
import { gzip, gunzipSync } from "node:zlib";
import { BSON, type Db, type Document } from "mongodb";
import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { runInLanes } from "./settlementLanes";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";

const CHUNK_SIZE = 2_000;
// Keep base64 and the receipt envelope inside Mongo's BSON document limit.
const CHUNK_RAW_BYTES = 8 * 1024 * 1024;
const CHUNK_ENCODED_BYTES = 15 * 1024 * 1024;
const compress = promisify(gzip);

interface FrozenBondInputChunk<T extends Document> {
  _id: string;
  values?: T[];
  compressedValues?: string;
}

function decodeChunkValues<T extends Document>(row: FrozenBondInputChunk<T>): T[] {
  if (typeof row.compressedValues === "string") {
    const raw = gunzipSync(Buffer.from(row.compressedValues, "base64"));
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
  if (worldId === undefined) {
    const state = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { resetWorldId: 1, worldEpochId: 1 } }
    );
    worldId = String(state?.resetWorldId ?? state?.worldEpochId ?? "legacy");
  }
  const world = worldId;
  let loadedNow: { keys: string[]; values: T[] } | undefined;
  const keys = await withTurnValueSettlement(
    db,
    `bond-input-${name}`,
    turn,
    async (tx) => {
      const readStartedAt = performance.now();
      const values = await load(tx);
      recordPhaseSubstep(`load.frozenInput.${name}.read`, performance.now() - readStartedAt);
      const encodeStartedAt = performance.now();
      const slices: { start: number; end: number }[] = [];
      let start = 0;
      let bytes = 18;
      for (let i = 0; i < values.length; i++) {
        const rowBytes = BSON.calculateObjectSize(values[i], { ignoreUndefined: true }) + 6;
        if (i - start === CHUNK_SIZE || (i > start && bytes + rowBytes > CHUNK_RAW_BYTES)) {
          slices.push({ start, end: i });
          start = i;
          bytes = 18;
        }
        bytes += rowBytes;
      }
      if (start < values.length) slices.push({ start, end: values.length });
      const keys = slices.map(({ start }) => `bond-input:${world}:${name}:${turn}:${start}`);
      const chunks: Array<Document & { _id: string }> = [];
      const tasks = slices.map((slice, index) => ({ ...slice, index }));
      await runInLanes(tasks, 4, async ({ start, end, index }) => {
        const raw = BSON.serialize({ values: values.slice(start, end) });
        const compressedValues = (await compress(raw, { level: 1 })).toString("base64");
        if (compressedValues.length > CHUNK_ENCODED_BYTES)
          throw new Error("Frozen bond servicing chunk exceeds the storage limit");
        chunks[index] = {
          _id: keys[index],
          kind: "frozen-bond-turn-input",
          currency: "MULTI",
          legs: [],
          projections: [],
          compressedValues,
          turn,
          worldId: world,
        };
      });
      recordPhaseSubstep(`load.frozenInput.${name}.encode`, performance.now() - encodeStartedAt);
      if (chunks.length)
        await bankMoneyMovesCollection<Document & { _id: string }>(tx).insertMany(chunks, {
          ordered: false,
        });
      loadedNow = { keys, values };
      return keys;
    },
    { sourceKey: String(turn), expectedWorldId: world }
  );
  if (!keys.length) return [];
  if (loadedNow?.keys === keys) return loadedNow.values;
  const chunks = await bankMoneyMovesCollection<FrozenBondInputChunk<T>>(db)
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
  const offsets = Array.from({ length: Math.ceil(values.length / 100) }, (_, index) => index * 100);
  await runInLanes(offsets, lanes, async (i) => {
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
  });
}
