import { runInLanes } from "@/lib/turn/settlementLanes";
import { constants, gunzipSync, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { BSON, Binary, type Db } from "mongodb";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import type {
  SupplyAgreementDelivery,
  SupplyAgreementSettlements,
} from "./settleSupplyAgreementsAllocation";

const CASH_PHASE = "supply-agreement-cash";
const CHUNK_PHASE = "supply-agreement-plan-chunk";
const PROJECTION_PHASE = "supply-agreement-projection";
const CHUNK_ROWS = 3000;
const CHUNK_ENCODED_BYTES = 15 * 1024 * 1024;
export function isRepeatZeroDelivery(delivery: SupplyAgreementDelivery): boolean {
  return (
    delivery.deliveredUnits === 0 &&
    (delivery.shortfallUnits ?? 0) === 0 &&
    (delivery.penaltyAnchor ?? 0) === 0 &&
    (delivery.supplierCashDeltaLocal ?? 0) === 0 &&
    (delivery.buyerCashDeltaLocal ?? 0) === 0 &&
    (delivery.unpaidSettlementAnchor ?? 0) === 0 &&
    delivery.previousDeliveredUnits === 0 &&
    delivery.previousTurn !== undefined
  );
}
export type SupplyPlanPart = Pick<
  SupplyAgreementSettlements,
  "deliveries" | "damages" | "settledPremiums" | "txEntries"
>;
export interface SupplyCashPlanManifest {
  worldId: string;
  turn: number;
  chunkKeys: string[];
  settledCount: number;
  totalPremiumAnchor: number;
  cashClosings: Array<{ corporationId: string; balance: number }>;
}
interface StoredPlanPart {
  _id: string;
  kind: "turn-value-settlement";
  phase: typeof CHUNK_PHASE;
  status: "applied";
  worldId: string;
  turn: number;
  result?: SupplyPlanPart;
  compressedResult?: Binary | { buffer: Record<string, number> | { data: number[] } };
  currency: "MULTI";
  legs: [];
  projections: [];
  createdAt: Date;
}
interface CashReceipt {
  _id: string;
  kind: "turn-value-settlement";
  phase: typeof CASH_PHASE;
  status: "applied";
  worldId: string;
  turn: number;
  result: SupplyCashPlanManifest;
  supplyProjectionsComplete?: boolean;
}
function planPartOf(row: StoredPlanPart): SupplyPlanPart {
  if (row.compressedResult) {
    const encoded = row.compressedResult;
    const storedBuffer = encoded.buffer as { data?: number[] } & Record<string, number>;
    const raw =
      encoded instanceof Binary
        ? encoded.buffer
        : Buffer.from(
            Array.isArray(storedBuffer.data)
              ? storedBuffer.data
              : (Object.values(storedBuffer) as number[])
          );
    const isZstd = raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd;
    const decoded = isZstd ? zstdDecompressSync(raw) : gunzipSync(raw);
    return (BSON.deserialize(decoded) as { result: SupplyPlanPart }).result;
  }
  if (row.result) return row.result;
  throw new Error("Frozen supply settlement plan is incomplete");
}
async function worldIdentity(db: Db): Promise<string> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { resetWorldId: 1, worldEpochId: 1 } }
  );
  return String(state?.resetWorldId ?? state?.worldEpochId ?? "legacy");
}

export interface PrecomputedSupplyCashPlan {
  applyCash: (db: Db) => Promise<boolean>;
  docs: StoredPlanPart[];
  freshParts: SupplyPlanPart[];
  manifest: SupplyCashPlanManifest;
}

function encodeSupplyPlanParts(
  worldId: string,
  turn: number,
  now: Date,
  plan: SupplyAgreementSettlements & { cashClosings: SupplyCashPlanManifest["cashClosings"] },
  keepFreshParts: boolean
): {
  docs: StoredPlanPart[];
  freshParts: SupplyPlanPart[];
  manifest: SupplyCashPlanManifest;
} {
  const deliveries = plan.deliveries.filter((delivery) => !isRepeatZeroDelivery(delivery));
  const count = Math.max(
    ...[deliveries, plan.damages, plan.settledPremiums, plan.txEntries].map((rows) =>
      Math.ceil(rows.length / CHUNK_ROWS)
    )
  );
  const docs: StoredPlanPart[] = [];
  const freshParts: SupplyPlanPart[] = [];
  for (let index = 0; index < count; index++) {
    const start = index * CHUNK_ROWS,
      end = start + CHUNK_ROWS;
    const part: SupplyPlanPart = {
      deliveries: deliveries.slice(start, end),
      damages: plan.damages.slice(start, end),
      settledPremiums: plan.settledPremiums.slice(start, end),
      txEntries: plan.txEntries.slice(start, end),
    };
    const serialized = BSON.serialize({ result: part });
    if (keepFreshParts) freshParts.push(part);
    const compressed = zstdCompressSync(serialized, {
      params: { [constants.ZSTD_c_compressionLevel]: -3 },
    });
    if (compressed.length > CHUNK_ENCODED_BYTES)
      throw new Error("Frozen supply settlement chunk exceeds the storage limit");
    docs.push({
      _id: `supply-plan:${worldId}:${turn}:${index}`,
      kind: "turn-value-settlement",
      phase: CHUNK_PHASE,
      status: "applied",
      worldId,
      turn,
      currency: "MULTI",
      legs: [],
      projections: [],
      createdAt: now,
      compressedResult: new Binary(compressed),
    });
  }
  const manifest: SupplyCashPlanManifest = {
    worldId,
    turn,
    chunkKeys: docs.map((doc) => doc._id),
    settledCount: plan.settledCount,
    totalPremiumAnchor: plan.totalPremiumAnchor,
    cashClosings: plan.cashClosings,
  };
  return { docs, freshParts, manifest };
}

/** Cash and the complete frozen plan commit together; large arrays live in bounded documents. */
export async function prepareSupplyCashPlan(
  db: Db,
  turn: number,
  now: Date,
  prepare: (
    db: Db
  ) => Promise<
    SupplyAgreementSettlements & { cashClosings: SupplyCashPlanManifest["cashClosings"] }
  >,
  receiveFreshParts?: (parts: SupplyPlanPart[]) => void,
  precompute?: (db: Db) => Promise<{
    plan: SupplyAgreementSettlements & { cashClosings: SupplyCashPlanManifest["cashClosings"] };
    applyCash: (db: Db) => Promise<boolean>;
  }>
): Promise<SupplyCashPlanManifest> {
  const worldId = await worldIdentity(db);
  // Pre-compute and compress outside the Mongo transaction so write locks are
  // not held across synchronous BSON serialization and zstd compression.
  let precomputed: PrecomputedSupplyCashPlan | undefined;
  if (precompute) {
    const existing = await bankMoneyMovesCollection<CashReceipt>(db).findOne(
      { _id: `source-value:${worldId}:${CASH_PHASE}:${turn}` },
      { projection: { status: 1, result: 1 } }
    );
    if (existing?.status === "applied" && existing.result) return existing.result;
    const { plan, applyCash } = await precompute(db);
    const encoded = encodeSupplyPlanParts(worldId, turn, now, plan, Boolean(receiveFreshParts));
    precomputed = { ...encoded, applyCash };
  }
  let prepared: { manifest: SupplyCashPlanManifest; freshParts: SupplyPlanPart[] } | undefined;
  let precomputedRejected = false;
  const manifest = await withTurnValueSettlement(
    db,
    CASH_PHASE,
    turn,
    async (db) => {
      if (precomputed && !precomputedRejected) {
        const applied = await precomputed.applyCash(db);
        if (applied) {
          if (precomputed.docs.length)
            await bankMoneyMovesCollection<StoredPlanPart>(db).insertMany(precomputed.docs, {
              ordered: false,
            });
          if (receiveFreshParts)
            prepared = { manifest: precomputed.manifest, freshParts: precomputed.freshParts };
          return precomputed.manifest;
        }
        precomputedRejected = true;
      }
      const plan = await prepare(db);
      const { docs, freshParts, manifest } = encodeSupplyPlanParts(
        worldId,
        turn,
        now,
        plan,
        Boolean(receiveFreshParts)
      );
      if (docs.length)
        await bankMoneyMovesCollection<StoredPlanPart>(db).insertMany(docs, { ordered: false });
      if (receiveFreshParts) prepared = { manifest, freshParts };
      return manifest;
    },
    { sourceKey: String(turn), expectedWorldId: worldId }
  );
  // A retry can adopt another transaction's receipt. Only reuse the plan that committed here.
  if (prepared?.manifest === manifest) receiveFreshParts?.(prepared.freshParts);
  return manifest;
}

/** Unfinished projection tails remain discoverable even after their cash turn completes. */
export async function pendingSupplyCashPlans(db: Db): Promise<SupplyCashPlanManifest[]> {
  const worldId = await worldIdentity(db);
  // Every supply-agreement-cash receipt uses deterministic _id
  // `source-value:${worldId}:${CASH_PHASE}:${turn}`, so scoping by _id prefix
  // turns a full bankMoneyMoves scan into a primary-key range scan over only
  // this world's supply cash receipts.
  const prefix = `source-value:${worldId}:${CASH_PHASE}:`;
  const rows = await bankMoneyMovesCollection<CashReceipt>(db)
    .find(
      {
        _id: { $gte: prefix, $lt: `${prefix}\uFFFF` },
        kind: "turn-value-settlement",
        phase: CASH_PHASE,
        status: "applied",
        worldId,
        supplyProjectionsComplete: { $ne: true },
      },
      { projection: { result: 1 } }
    )
    .sort({ turn: 1 })
    .toArray();
  return rows.map((row) => row.result);
}

/** Each bounded receipt tail is atomic; completed tails never emit their receipts twice. */
export async function replaySupplyPlan(
  db: Db,
  manifest: SupplyCashPlanManifest,
  apply: (db: Db, part: SupplyPlanPart) => Promise<void>,
  freshParts?: SupplyPlanPart[]
): Promise<SupplyPlanPart[]> {
  if ((await worldIdentity(db)) !== manifest.worldId)
    throw new Error("Supply projection world changed");
  const projectionKeys = manifest.chunkKeys.map(
    (key) => `source-value:${manifest.worldId}:${PROJECTION_PHASE}:${key}`
  );
  const receipts = bankMoneyMovesCollection<
    Omit<StoredPlanPart, "phase"> & { phase: string; sourceKey?: string }
  >(db);
  const completed = new Set<string>();
  let parts = freshParts ?? [];
  if (!freshParts && manifest.chunkKeys.length) {
    const stored = await receipts
      .find(
        {
          _id: { $in: [...manifest.chunkKeys, ...projectionKeys] },
          status: "applied",
          worldId: manifest.worldId,
          turn: manifest.turn,
        },
        { projection: { result: 1, compressedResult: 1, kind: 1, phase: 1, sourceKey: 1 } }
      )
      .toArray();
    const chunks = new Map<string, SupplyPlanPart>();
    for (const row of stored) {
      if (row.kind !== "turn-value-settlement") continue;
      if (row.phase === CHUNK_PHASE) chunks.set(row._id, planPartOf(row as StoredPlanPart));
      if (
        row.phase === PROJECTION_PHASE &&
        row.sourceKey &&
        row._id === `source-value:${manifest.worldId}:${PROJECTION_PHASE}:${row.sourceKey}`
      )
        completed.add(row._id);
    }
    parts = manifest.chunkKeys.map((key) => {
      const part = chunks.get(key);
      if (!part) throw new Error("Frozen supply settlement plan is incomplete");
      return part;
    });
  }
  const pending = manifest.chunkKeys.flatMap((key, index) =>
    completed.has(projectionKeys[index]!) ? [] : [{ key, part: parts[index]! }]
  );
  await runInLanes(pending, 6, async ({ key, part }) => {
    await withTurnValueSettlement(
      db,
      PROJECTION_PHASE,
      manifest.turn,
      async (db) => {
        await apply(db, part);
        return { deliveries: part.deliveries.length, receipts: part.txEntries.length };
      },
      { sourceKey: key, expectedWorldId: manifest.worldId }
    );
  });
  const receiptKeys = [
    `source-value:${manifest.worldId}:${CASH_PHASE}:${manifest.turn}`,
    ...manifest.chunkKeys,
    ...projectionKeys,
  ];
  const saved = await bankMoneyMovesCollection<{
    _id: string;
    worldId: string;
    turn: number;
    supplyProjectionsComplete?: boolean;
  }>(db).updateMany(
    {
      _id: { $in: receiptKeys },
      worldId: manifest.worldId,
      turn: manifest.turn,
    },
    { $set: { supplyProjectionsComplete: true } }
  );
  if (saved.matchedCount !== receiptKeys.length)
    throw new Error("Supply receipts disappeared before projection completion");
  return parts;
}

/** Read frozen cash-plan inputs when projection delivery runs after the turn. */
export async function loadSupplyPlanParts(
  db: Db,
  manifest: SupplyCashPlanManifest
): Promise<SupplyPlanPart[]> {
  if ((await worldIdentity(db)) !== manifest.worldId)
    throw new Error("Supply projection world changed");
  if (manifest.chunkKeys.length === 0) return [];
  const rows = await bankMoneyMovesCollection<StoredPlanPart>(db)
    .find(
      {
        _id: { $in: manifest.chunkKeys },
        kind: "turn-value-settlement",
        phase: CHUNK_PHASE,
        status: "applied",
        worldId: manifest.worldId,
        turn: manifest.turn,
      },
      { projection: { result: 1, compressedResult: 1 } }
    )
    .toArray();
  const byKey = new Map(rows.map((row) => [row._id, planPartOf(row)]));
  return manifest.chunkKeys.map((key) => {
    const part = byKey.get(key);
    if (!part) throw new Error("Frozen supply settlement plan is incomplete");
    return part;
  });
}
