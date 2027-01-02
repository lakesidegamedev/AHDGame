/**
 * Declarative slice registry and deterministic prod-scale fixtures for
 * single-phase/substep turn-time proofs (`scripts/perf/turn-proof.ts`).
 *
 * Slices run strictly against isolated loopback MongoDB databases (or offline
 * in memory). No regular expressions are used anywhere in this module.
 */

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import type { ProofExplainSummary } from "./turnCriticalPath";
import { getNationalBudgetId } from "@/lib/budget/budgetId";
import type { CountryId } from "@/lib/constants/countries";

export const FROZEN_CLOCK_MS = Date.UTC(2026, 9, 5, 0, 0, 0);
export const FROZEN_NOW = new Date(FROZEN_CLOCK_MS);
export const DEFAULT_SLICE_TURN = 500;

export interface SliceSeedOptions {
  turn?: number;
  scale?: number;
  copiedFromSource?: boolean;
}

export interface SliceFixtureState {
  turn: number;
  now: Date;
  meta: Record<string, unknown>;
}

export interface SliceRunContext {
  db: Db | null;
  fixture: SliceFixtureState;
  rng: () => number;
  cwd: string;
}

export interface SliceStateCapture {
  digest: string;
  docCounts: Record<string, number>;
  canonicalJsonPath?: string;
}

export interface CaptureOptions {
  persistPath?: string;
  ignoreFields?: Record<string, readonly string[]>;
}

export interface SliceDefinition {
  name: string;
  mode: "mongo" | "offline";
  targetPhase: string;
  targetSubstep?: string;
  readCollections: readonly string[];
  writeCollections: readonly string[];
  /** Explicit non-authoritative fields excluded from parity digests (must be justified). */
  ignoreFields?: Record<string, readonly string[]>;
  /** Number of consecutive turns executed inside one timed run (default 1). */
  turnsPerRun?: number;
  seedFixture(db: Db | null, options: SliceSeedOptions): Promise<SliceFixtureState>;
  ensureIndexes?(db: Db, cwd: string): Promise<void>;
  explainQueries?(db: Db, fixture: SliceFixtureState): Promise<ProofExplainSummary[]>;
  run(context: SliceRunContext): Promise<unknown>;
  captureState(
    db: Db | null,
    result: unknown,
    options?: CaptureOptions
  ): Promise<SliceStateCapture>;
}

/** Deterministic PRNG (Mulberry32) so baseline and candidate see identical randomness. */
export function createSeededRng(seed = 0x51a7c3d1): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic ObjectId from an integer index. */
export function detOid(index: number): ObjectId {
  return new ObjectId(Math.abs(Math.trunc(index)).toString(16).padStart(24, "0"));
}

/** Resolve and dynamically import a module from the target worktree (`cwd`). */
export async function importTargetModule<T = Record<string, unknown>>(
  cwd: string,
  relPath: string
): Promise<T> {
  const fullPath = resolve(cwd, relPath);
  return (await import(pathToFileURL(fullPath).href)) as T;
}

async function tryRunIndexSeeder(
  cwd: string,
  relPath: string,
  exportName: string,
  db: Db
): Promise<void> {
  try {
    const mod = await importTargetModule<Record<string, unknown>>(cwd, relPath);
    const fn = mod[exportName];
    if (typeof fn === "function") {
      await (fn as (database: Db, log: (msg: string) => void) => Promise<void>)(db, () => {});
    }
  } catch {
    // Baseline revisions may omit a newer index seeder; let the slice proceed.
  }
}

function collectPlanStages(node: unknown, stages: string[]): void {
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  if (typeof record.stage === "string") stages.push(record.stage);
  if (record.inputStage) collectPlanStages(record.inputStage, stages);
  if (record.outerStage) collectPlanStages(record.outerStage, stages);
  if (record.innerStage) collectPlanStages(record.innerStage, stages);
  if (Array.isArray(record.inputStages)) {
    for (const child of record.inputStages) collectPlanStages(child, stages);
  }
  if (Array.isArray(record.shards)) {
    for (const shard of record.shards) {
      if (shard && typeof shard === "object") {
        const s = shard as Record<string, unknown>;
        collectPlanStages(s.winningPlan ?? s.queryPlan ?? s, stages);
      }
    }
  }
  if (record.winningPlan) collectPlanStages(record.winningPlan, stages);
  if (record.queryPlan) collectPlanStages(record.queryPlan, stages);
}

export function extractExplainSummary(name: string, explainDoc: Document): ProofExplainSummary {
  const queryPlanner = (explainDoc.queryPlanner ?? {}) as Record<string, unknown>;
  const executionStats = (explainDoc.executionStats ?? {}) as Record<string, unknown>;
  const stageContainer = (executionStats.executionStages ??
    queryPlanner.winningPlan ??
    {}) as Record<string, unknown>;
  const stages: string[] = [];
  collectPlanStages(stageContainer, stages);

  // For aggregations, Mongo nests stages inside `stages[].$cursor.queryPlanner`.
  if (stages.length === 0 && Array.isArray(explainDoc.stages)) {
    for (const pipelineStage of explainDoc.stages) {
      const cursor = (pipelineStage as Record<string, unknown>)?.$cursor as
        Record<string, unknown> | undefined;
      if (cursor) {
        collectPlanStages(cursor.executionStats ?? cursor.queryPlanner, stages);
      }
    }
  }

  const winningPlanStage = stages[0] ?? "UNKNOWN";
  return {
    name,
    winningPlanStage,
    hasCollscan: stages.includes("COLLSCAN"),
    totalDocsExamined: Number(executionStats.totalDocsExamined ?? 0),
    totalKeysExamined: Number(executionStats.totalKeysExamined ?? 0),
    nReturned: Number(executionStats.nReturned ?? 0),
  };
}

export async function explainFind(
  db: Db,
  name: string,
  collection: string,
  filter: Document,
  options: { sort?: Document; limit?: number; projection?: Document } = {}
): Promise<ProofExplainSummary> {
  let cursor = db.collection(collection).find(filter, {
    ...(options.projection ? { projection: options.projection } : {}),
  });
  if (options.sort) cursor = cursor.sort(options.sort);
  if (options.limit) cursor = cursor.limit(options.limit);
  const explained = (await cursor.explain("executionStats")) as Document;
  return extractExplainSummary(name, explained);
}

export async function explainAggregate(
  db: Db,
  name: string,
  collection: string,
  pipeline: Document[]
): Promise<ProofExplainSummary> {
  const explained = (await db
    .collection(collection)
    .aggregate(pipeline)
    .explain("executionStats")) as Document;
  return extractExplainSummary(name, explained);
}

function stripIgnoredFields(value: unknown, ignored: ReadonlySet<string>): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (
    typeof value === "object" &&
    "toHexString" in value &&
    typeof value.toHexString === "function"
  ) {
    return (value as { toHexString(): string }).toHexString();
  }
  if (value instanceof Map) {
    const entries = [...value.entries()]
      .map(([k, v]) => [String(k), stripIgnoredFields(v, ignored)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries);
  }
  if (value instanceof Set) {
    return [...value.values()]
      .map((v) => stripIgnoredFields(v, ignored))
      .sort((a, b) => {
        const sa = JSON.stringify(a);
        const sb = JSON.stringify(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripIgnoredFields(item, ignored));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      if (ignored.has(key)) continue;
      out[key] = stripIgnoredFields(record[key], ignored);
    }
    return out;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return 0;
    const rounded = Math.round(value * 1e6) / 1e6;
    return Object.is(rounded, -0) ? 0 : rounded;
  }
  return value;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function captureWriteState(
  db: Db | null,
  collections: readonly string[],
  result: unknown,
  options: CaptureOptions = {},
  sliceIgnore: Record<string, readonly string[]> = {}
): Promise<SliceStateCapture> {
  const { canonicalDoc, TIMESTAMP_FIELDS } = await importTargetModule<{
    canonicalDoc: (
      collection: string,
      doc: Record<string, unknown> | null,
      opts?: { dropId?: boolean }
    ) => Record<string, unknown> | null;
    TIMESTAMP_FIELDS: Set<string>;
  }>(process.cwd(), "scripts/turn-engine/lib.ts");

  const docCounts: Record<string, number> = {};
  const payload: Record<string, unknown> = {};
  const mergedIgnore = (collection: string): Set<string> => {
    const set = new Set<string>(TIMESTAMP_FIELDS);
    for (const field of sliceIgnore["*"] ?? []) set.add(field);
    for (const field of sliceIgnore[collection] ?? []) set.add(field);
    for (const field of options.ignoreFields?.["*"] ?? []) set.add(field);
    for (const field of options.ignoreFields?.[collection] ?? []) set.add(field);
    return set;
  };

  if (db) {
    const sortedCollections = [...new Set(collections)].sort();
    for (const collection of sortedCollections) {
      const docs = await db.collection(collection).find({}).sort({ _id: 1 }).toArray();
      docCounts[collection] = docs.length;
      const ignored = mergedIgnore(collection);
      payload[collection] = docs.map((doc) => {
        const canonical = canonicalDoc(collection, doc as Record<string, unknown>);
        return stripIgnoredFields(canonical, ignored);
      });
    }
  }

  payload.__result = stripIgnoredFields(result ?? null, mergedIgnore("__result"));
  const serialized = JSON.stringify(payload);
  const digest = sha256Hex(serialized);
  let canonicalJsonPath: string | undefined;
  if (options.persistPath) {
    writeFileSync(options.persistPath, serialized);
    canonicalJsonPath = options.persistPath;
  }
  return {
    digest,
    docCounts,
    ...(canonicalJsonPath ? { canonicalJsonPath } : {}),
  };
}

/** Insert documents in bounded batches to avoid exceeding Mongo message size limits. */
async function insertInBatches(
  db: Db,
  collection: string,
  docs: Document[],
  batchSize = 2_000
): Promise<void> {
  if (docs.length === 0) return;
  const col = db.collection(collection);
  for (let i = 0; i < docs.length; i += batchSize) {
    await col.insertMany(docs.slice(i, i + batchSize), { ordered: false });
  }
}

const COUNTRY_CODES = [
  "US",
  "UK",
  "DE",
  "FR",
  "JP",
  "CN",
  "RU",
  "CA",
  "AU",
  "BR",
  "IN",
  "MX",
  "KR",
  "IT",
  "ES",
  "NL",
  "SE",
  "PL",
  "TR",
  "ID",
  "ZA",
  "AR",
] as const;

const COUNTRY_CURRENCIES: Record<string, string> = {
  US: "USD",
  UK: "GBP",
  DE: "EUR",
  FR: "EUR",
  JP: "JPY",
  CN: "CNY",
  RU: "RUB",
  CA: "CAD",
  AU: "AUD",
  BR: "BRL",
  IN: "INR",
  MX: "MXN",
  KR: "KRW",
  IT: "EUR",
  ES: "EUR",
  NL: "EUR",
  SE: "SEK",
  PL: "PLN",
  TR: "TRY",
  ID: "IDR",
  ZA: "ZAR",
  AR: "ARS",
};

function stringIdCollection(db: Db, name: string) {
  return db.collection<Document & { _id: string }>(name);
}

const BUDGET_ID = (countryId: string) => getNationalBudgetId(countryId as CountryId);

// ---------------------------------------------------------------------------
// 1. treasury-prepare
// ---------------------------------------------------------------------------
const treasuryPrepareSlice: SliceDefinition = {
  name: "treasury-prepare",
  mode: "mongo",
  targetPhase: "treasuryTurn",
  targetSubstep: "sovereignCoupons.prepare",
  readCollections: ["federalBudget", "sovereignCouponClaims", "bankMoneyMoves"],
  writeCollections: [],
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) {
      const budgets = await db.collection("federalBudget").find({}).toArray();
      return { turn, now: FROZEN_NOW, meta: { budgets } };
    }
    const budgets = COUNTRY_CODES.map((countryId, idx) => ({
      _id: BUDGET_ID(countryId),
      countryId,
      currencyCode: COUNTRY_CURRENCIES[countryId] ?? "USD",
      treasuryCashLocal: 2_000_000_000 + idx * 100_000_000,
      treasuryBalance: 0,
      sovereignCouponClaims: [],
    }));
    await insertInBatches(db, "federalBudget", budgets);

    const claims: Document[] = [];
    const batchMoves: Document[] = [];
    const historicalTurns = 200;
    const rng = createSeededRng(1001);

    for (let bIdx = 0; bIdx < budgets.length; bIdx++) {
      const budgetId = budgets[bIdx]._id;
      const currency = budgets[bIdx].currencyCode;
      // Match Turn-1074 arrears shape: 3 budgets carry recent open claims while
      // the remaining 19 budgets are fully settled.
      if (bIdx < 3) {
        for (let i = 0; i < 100; i++) {
          const dueTurn = turn - 15 + (i % 16);
          claims.push({
            _id: `sovereign-coupon:b${bIdx}-open-${i}:${dueTurn}`,
            budgetId,
            order: i,
            claim: {
              id: `sovereign-coupon:b${bIdx}-open-${i}:${dueTurn}`,
              bondId: detOid(10_000 + bIdx * 1000 + i).toHexString(),
              dueTurn,
              currencyCode: currency,
              amountLocal: 100_000 + Math.floor(rng() * 500_000),
              holders: [
                {
                  kind: i % 3 === 0 ? "corporation" : "character",
                  id: detOid(20_000 + i).toHexString(),
                  units: 10,
                },
              ],
            },
            createdAt: FROZEN_NOW,
          });
        }
      }
      for (let i = 0; i < 50; i++) {
        const dueTurn = turn - 200 + i;
        claims.push({
          _id: `sovereign-coupon:b${bIdx}-settled-${i}:${dueTurn}`,
          budgetId,
          order: i,
          settledTurn: dueTurn + 1,
          claim: {
            id: `sovereign-coupon:b${bIdx}-settled-${i}:${dueTurn}`,
            bondId: detOid(30_000 + bIdx * 1000 + i).toHexString(),
            dueTurn,
            currencyCode: currency,
            amountLocal: 50_000 + i * 1000,
            holders: [{ kind: "character", id: detOid(40_000 + i).toHexString(), units: 5 }],
          },
          createdAt: FROZEN_NOW,
        });
      }
    }

    // 4,000 historical sovereign-coupon-batch docs across 200 turns.
    for (let t = 0; t < historicalTurns; t++) {
      const batchTurn = turn - historicalTurns + t;
      for (let bIdx = 0; bIdx < 20; bIdx++) {
        const budgetId = budgets[bIdx]._id;
        const claimIds = [`sovereign-coupon:b${bIdx}-settled-${t % 50}:${turn - 200 + (t % 50)}`];
        batchMoves.push({
          _id: `sovereign-coupon-batch:${budgetId}:${batchTurn}`,
          kind: "sovereign_coupon_funded_batch_payout",
          turn: batchTurn,
          status: "applied",
          projectionsCompletedAt: FROZEN_NOW,
          projections: [{ applied: true }],
          event: { meta: { claimIds: claimIds.join(",") } },
          createdAt: FROZEN_NOW,
        });
      }
    }

    // 20 zero-projection batches (applied, missing projectionsCompletedAt).
    for (let i = 0; i < 20; i++) {
      const budgetId = budgets[i % budgets.length]._id;
      batchMoves.push({
        _id: `sovereign-coupon-batch:${budgetId}:${turn - 300 - i}`,
        kind: "sovereign_coupon_funded_batch_payout",
        turn: turn - 300 - i,
        status: "applied",
        projections: [],
        event: {
          meta: { claimIds: `sovereign-coupon:b${i % 3}-open-0:${turn - 15}` },
        },
        createdAt: FROZEN_NOW,
      });
    }

    // 5 partial batches.
    for (let i = 0; i < 5; i++) {
      const budgetId = budgets[i % 3]._id;
      batchMoves.push({
        _id: `sovereign-coupon-batch:${budgetId}:${turn - 250 - i}`,
        kind: "sovereign_coupon_funded_batch_payout",
        turn: turn - 250 - i,
        status: "partial",
        projections: [{ applied: false }],
        event: { meta: { claimIds: `sovereign-coupon:b${i % 3}-open-1:${turn - 14}` } },
        createdAt: FROZEN_NOW,
      });
    }

    // 3 legacy rows missing kind/turn.
    for (let i = 0; i < 3; i++) {
      const budgetId = budgets[i]._id;
      batchMoves.push({
        _id: `sovereign-coupon-batch:${budgetId}:legacy-${i}`,
        status: "applied",
        event: { meta: { claimIds: `sovereign-coupon:b${i}-open-2:${turn - 13}` } },
        createdAt: FROZEN_NOW,
      });
    }

    // 20,000 background bankMoneyMoves.
    for (let i = 0; i < 20_000; i++) {
      batchMoves.push({
        _id: `bg-move:${i}`,
        kind: "loan_service",
        turn: turn - (i % 150),
        status: "applied",
        projectionsCompletedAt: FROZEN_NOW,
        createdAt: FROZEN_NOW,
      });
    }

    await insertInBatches(db, "sovereignCouponClaims", claims);
    await insertInBatches(db, "bankMoneyMoves", batchMoves);

    return {
      turn,
      now: FROZEN_NOW,
      meta: {
        budgets,
        receiptClaimIds: [
          `sovereign-coupon:b0-open-0:${turn - 15}`,
          `sovereign-coupon:b1-open-1:${turn - 14}`,
        ],
      },
    };
  },
  async ensureIndexes(db, cwd) {
    await tryRunIndexSeeder(cwd, "src/lib/admin/seed/indexes/banking.ts", "seedBankingIndexes", db);
  },
  async explainQueries(db, fixture) {
    const turn = fixture.turn;
    const sampleBudgetId = "federal";
    const batchFilter = {
      $or: [
        {
          kind: "sovereign_coupon_funded_batch_payout",
          _id: {
            $gte: `sovereign-coupon-batch:${sampleBudgetId}:`,
            $lt: `sovereign-coupon-batch:${sampleBudgetId};`,
          },
          turn: { $gte: turn - 120, $lte: turn },
        },
        { kind: "sovereign_coupon_funded_batch_payout", status: "partial" },
        {
          kind: "sovereign_coupon_funded_batch_payout",
          projectionsCompletedAt: { $exists: false },
        },
      ],
    };
    return [
      await explainFind(
        db,
        "openClaimsByDueTurn",
        "sovereignCouponClaims",
        {
          budgetId: sampleBudgetId,
          settledTurn: { $exists: false },
        },
        { sort: { "claim.dueTurn": 1 }, limit: 1 }
      ),
      await explainFind(
        db,
        "openClaimsByAmount",
        "sovereignCouponClaims",
        {
          budgetId: sampleBudgetId,
          settledTurn: { $exists: false },
        },
        { sort: { "claim.amountLocal": 1 }, limit: 1 }
      ),
      await explainFind(db, "batchOwnershipRead", "bankMoneyMoves", batchFilter),
    ];
  },
  async run(context) {
    const mod = await importTargetModule<{
      readOpenCouponBounds: (db: Db, budgetIds: string[]) => Promise<unknown[]>;
      loadSovereignCouponSettlementPrefetch: (
        db: Db,
        input: {
          budgets: Array<{
            _id: string;
            countryId?: string;
            treasuryCashLocal?: number;
            sovereignCouponClaims?: unknown[];
          }>;
          turn: number;
          receiptClaimIds: string[];
          openingBounds?: Promise<unknown[]>;
        }
      ) => Promise<unknown>;
    }>(context.cwd, "src/lib/banking/sovereignCouponPrefetch.ts");
    const budgets = (context.fixture.meta.budgets ?? []) as Array<{
      _id: string;
      countryId?: string;
      treasuryCashLocal?: number;
      sovereignCouponClaims?: unknown[];
    }>;
    const receiptClaimIds = (context.fixture.meta.receiptClaimIds ?? []) as string[];
    const openingBounds = mod.readOpenCouponBounds(
      context.db!,
      budgets.map((b) => String(b._id))
    );
    return mod.loadSovereignCouponSettlementPrefetch(context.db!, {
      budgets,
      turn: context.fixture.turn,
      receiptClaimIds,
      openingBounds,
    });
  },
  captureState(db, result, options) {
    // Normalize batchesByBudget list ordering by _id since downstream consumers
    // sort or index by key rather than Mongo SUBPLAN emission order.
    let normalized = result;
    if (result && typeof result === "object" && "batchesByBudget" in result) {
      const r = result as { batchesByBudget?: unknown };
      if (r.batchesByBudget instanceof Map) {
        const sortedMap = new Map<string, unknown[]>();
        for (const [k, v] of r.batchesByBudget.entries()) {
          const items = Array.isArray(v)
            ? [...v].sort((a, b) => {
                const aid = String((a as { _id?: unknown })?._id ?? "");
                const bid = String((b as { _id?: unknown })?._id ?? "");
                return aid < bid ? -1 : aid > bid ? 1 : 0;
              })
            : v;
          sortedMap.set(k, items as unknown[]);
        }
        normalized = { ...r, batchesByBudget: sortedMap };
      }
    }
    return captureWriteState(db, this.writeCollections, normalized, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 2. bond-coupon-fees
// ---------------------------------------------------------------------------
const bondCouponFeesSlice: SliceDefinition = {
  name: "bond-coupon-fees",
  mode: "mongo",
  targetPhase: "bondTurn",
  targetSubstep: "couponFees",
  readCollections: ["corporationHistory", "bankMoneyMoves"],
  writeCollections: ["corporationHistory"],
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) {
      return { turn, now: FROZEN_NOW, meta: { fees: [], legacyIncome: [], issuerCosts: [] } };
    }
    const corpCount = 2_050;
    const historyDocs: Document[] = [];
    for (let i = 0; i < corpCount; i++) {
      const corpId = detOid(100_000 + i);
      historyDocs.push({
        _id: detOid(200_000 + i),
        corporationId: corpId,
        turn,
        currencyCode: i % 3 === 0 ? "EUR" : "USD",
        fxRateAtWrite: i % 3 === 0 ? 1.1 : 1,
        bondCouponFxFees: 0,
        settledBondCouponIncome: 0,
        settledBondInterestPaid: 0,
        perTurnBondCouponIncome: i % 5 === 0 ? 1200 : 0,
        perTurnBondDragOnNetIncome: 0,
        perTurnBondInterestExpense: i % 11 === 0 ? 400 : 0,
      });
    }
    // Add prior-turn history noise to test index selectivity.
    for (let i = 0; i < 1_000; i++) {
      historyDocs.push({
        _id: detOid(300_000 + i),
        corporationId: detOid(100_000 + i),
        turn: turn - 1,
        currencyCode: "USD",
        fxRateAtWrite: 1,
      });
    }
    await insertInBatches(db, "corporationHistory", historyDocs);

    const moves: Document[] = [];
    for (let b = 0; b < 22; b++) {
      const legs: Document[] = [];
      for (let l = 0; l < 300; l++) {
        if (l < 20) {
          const corpIdx = (b * 20 + l) % corpCount;
          legs.push({
            kind: "credit",
            applied: true,
            collection: "corporations",
            path: l % 4 === 0 ? "bankCharter.cashReserves" : "liquidCapital",
            amount: 5_000 + l * 100 + b * 17,
            valuation: { localPerAnchor: l % 3 === 0 ? 1.1 : 1 },
            filter: { _id: detOid(100_000 + corpIdx) },
          });
        } else {
          legs.push({
            kind: "credit",
            applied: true,
            collection: "characters",
            path: "cashOnHand",
            amount: 500 + l,
            valuation: { localPerAnchor: 1 },
            filter: { _id: detOid(400_000 + l) },
          });
        }
      }
      moves.push({
        _id: `sovereign-coupon-batch:${BUDGET_ID(COUNTRY_CODES[b])}:${turn}`,
        kind: "sovereign_coupon_funded_batch_payout",
        turn,
        status: "applied",
        legs,
        createdAt: FROZEN_NOW,
      });
    }
    await insertInBatches(db, "bankMoneyMoves", moves);

    const fees = Array.from({ length: 100 }, (_, i) => [
      detOid(100_000 + i).toHexString(),
      12.5 + i * 0.25,
    ]);
    const legacyIncome = Array.from({ length: 50 }, (_, i) => [
      detOid(100_000 + i * 2).toHexString(),
      250 + i * 10,
    ]);
    const issuerCosts = Array.from({ length: 60 }, (_, i) => [
      detOid(100_000 + i * 3).toHexString(),
      700 + i * 5,
    ]);
    return { turn, now: FROZEN_NOW, meta: { fees, legacyIncome, issuerCosts } };
  },
  async ensureIndexes(db, cwd) {
    await tryRunIndexSeeder(cwd, "src/lib/admin/seed/indexes/banking.ts", "seedBankingIndexes", db);
    await tryRunIndexSeeder(
      cwd,
      "src/lib/admin/seed/indexes/turnHotPath.ts",
      "seedTurnHotPathIndexes",
      db
    );
  },
  async explainQueries(db, fixture) {
    return [
      await explainFind(db, "corporationHistoryTurn", "corporationHistory", { turn: fixture.turn }),
      await explainFind(db, "fundedCouponMovesTurn", "bankMoneyMoves", {
        turn: fixture.turn,
        status: { $in: ["applied", "partial"] },
        kind: { $in: ["sovereign_coupon_funded_payout", "sovereign_coupon_funded_batch_payout"] },
      }),
    ];
  },
  async run(context) {
    const mod = await importTargetModule<{
      recordBondCouponFees: (
        db: Db,
        turn: number,
        fees: ReadonlyMap<string, number>,
        legacyIncome: ReadonlyMap<string, number>,
        issuerCosts: ReadonlyMap<string, number>
      ) => Promise<void>;
    }>(context.cwd, "src/lib/turn/bondCouponFeeHistory.ts");
    const fees = new Map<string, number>(
      (context.fixture.meta.fees as Array<[string, number]>) ?? []
    );
    const legacyIncome = new Map<string, number>(
      (context.fixture.meta.legacyIncome as Array<[string, number]>) ?? []
    );
    const issuerCosts = new Map<string, number>(
      (context.fixture.meta.issuerCosts as Array<[string, number]>) ?? []
    );
    await mod.recordBondCouponFees(
      context.db!,
      context.fixture.turn,
      fees,
      legacyIncome,
      issuerCosts
    );
    return { ok: true };
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 3. bond-recovery
// ---------------------------------------------------------------------------
const bondRecoverySlice: SliceDefinition = {
  name: "bond-recovery",
  mode: "mongo",
  targetPhase: "bondTurn",
  targetSubstep: "sovereignRecovery",
  readCollections: ["federalBudget"],
  writeCollections: ["federalBudget", "bankMoneyMoves"],
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) return { turn, now: FROZEN_NOW, meta: {} };
    const docs: Document[] = COUNTRY_CODES.map((countryId, idx) => {
      const state = idx < 4 ? "recovering" : idx < 7 ? "defaulted" : "normal";
      return {
        _id: BUDGET_ID(countryId),
        countryId,
        currencyCode: COUNTRY_CURRENCIES[countryId] ?? "USD",
        sovereignCrisisState: state,
        ...(idx < 7
          ? {
              crisisChoice: idx % 2 === 0 ? "restructure" : "repudiate",
              lastDefaultTurn: turn - 20 - idx,
            }
          : {}),
        creditRating: state === "recovering" ? "CC" : state === "defaulted" ? "D" : "AA",
        debtToGdpRatio: state === "normal" ? 0.55 : 1.15,
        revenue: { total: 120_000_000 },
        spending: {
          total: state === "recovering" ? 100_000_000 : 125_000_000,
          debtInterest: 10_000_000,
        },
        recoveryStartedAt: state === "recovering" ? { turn: turn - 12 } : null,
        recoveryFiscalDisciplineStreak: state === "recovering" ? 4 + idx : 0,
        recoveryGdpPenaltyTurnsRemaining: state === "recovering" ? 6 - idx : 0,
      };
    });
    await insertInBatches(db, "federalBudget", docs);
    return { turn, now: FROZEN_NOW, meta: {} };
  },
  async ensureIndexes(db, cwd) {
    await tryRunIndexSeeder(
      cwd,
      "src/lib/admin/seed/indexes/sovereignDefault.ts",
      "seedSovereignDefaultIndexes",
      db
    );
  },
  async explainQueries(db, fixture) {
    return [
      await explainFind(db, "sovereignRecoveryScan", "federalBudget", {
        $or: [
          { sovereignCrisisState: "recovering" },
          {
            lastDefaultTurn: { $gte: 0, $lte: fixture.turn },
            crisisChoice: { $in: ["repudiate", "restructure"] },
          },
        ],
      }),
    ];
  },
  async run(context) {
    const mod = await importTargetModule<{
      processSovereignRecoveryTurn: (db: Db, currentTurn: number) => Promise<unknown>;
    }>(context.cwd, "src/lib/sovereignDefault/recovery/recoveryTurn.ts");
    return mod.processSovereignRecoveryTurn(context.db!, context.fixture.turn);
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 4. bond-remaining
// ---------------------------------------------------------------------------
const MATURITY_COUNTRIES = [
  { countryId: "US", currency: "USD", budgetId: "federal", anchorRate: 1, centralBankId: "US" },
  { countryId: "DE", currency: "EUR", budgetId: "DE", anchorRate: 1.1, centralBankId: "ECB" },
  { countryId: "UK", currency: "GBP", budgetId: "UK", anchorRate: 1.3, centralBankId: "UK" },
  { countryId: "FR", currency: "EUR", budgetId: "FR", anchorRate: 1.1, centralBankId: "ECB" },
  { countryId: "JP", currency: "JPY", budgetId: "JP", anchorRate: 150, centralBankId: "JP" },
] as const;

const bondRemainingSlice: SliceDefinition = {
  name: "bond-remaining",
  mode: "mongo",
  targetPhase: "bondTurn",
  targetSubstep: "maturitySettlement.remaining",
  readCollections: [
    "bonds",
    "federalBudget",
    "corporations",
    "characters",
    "indexFunds",
    "npps",
    "bondMarketPools",
    "centralBanks",
    "exchangeRates",
    "depositInsuranceFunds",
    "bankMoneyMoves",
    "resetNationalTreasuries",
  ],
  writeCollections: [
    "bonds",
    "federalBudget",
    "corporations",
    "characters",
    "indexFunds",
    "npps",
    "bondMarketPools",
    "centralBanks",
    "depositInsuranceFunds",
    "bankMoneyMoves",
  ],
  ignoreFields: {
    // Wall-clock projection timestamps and auto-generated tx-log ObjectIds vary per run.
    bankMoneyMoves: ["appliedAt", "claimedAt", "projectionsCompletedAt"],
    financialTxLog: ["_id"],
  },
  async seedFixture(db, options) {
    const turn = options.turn ?? 48;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) return { turn, now: FROZEN_NOW, meta: { bonds: [] } };

    const budgets: Document[] = [];
    const centralBanks = new Map<string, Document>();
    const pools = new Map<string, Document>();
    const funds = new Map<string, Document>();
    const fxRates = new Map<string, Document>();

    for (const c of MATURITY_COUNTRIES) {
      budgets.push({
        _id: c.budgetId,
        countryId: c.countryId,
        currencyCode: c.currency,
        treasuryBalance: 0,
        treasuryCashLocal: 5_000_000_000,
        debt: { principal: 0 },
        spending: { total: 1_000_000, debtInterest: 0 },
        revenue: { total: 1_000_000 },
        surplus: 0,
        gdp: 9_000_000_000,
      });
      centralBanks.set(c.centralBankId, {
        _id: c.centralBankId,
        reserveBalance: 0,
        primeRate: 6,
      });
      pools.set(c.currency, { _id: c.currency, cashLocal: 0, appetiteByCountry: {} });
      funds.set(c.currency, { _id: c.currency, balance: 0 });
      fxRates.set(c.currency, {
        _id: c.currency,
        currencyCode: c.currency,
        rateToUsd: c.anchorRate,
        localPerAnchor: c.anchorRate,
        updatedAt: FROZEN_NOW,
      });
    }

    const bonds: Document[] = [];
    const characters: Document[] = [];
    const corporations: Document[] = [];
    const indexFunds: Document[] = [];
    const npps: Document[] = [];
    const faceValue = 1_000;

    for (let ci = 0; ci < MATURITY_COUNTRIES.length; ci++) {
      const c = MATURITY_COUNTRIES[ci];
      for (let bi = 0; bi < 6; bi++) {
        const idx = ci * 6 + bi;
        const charId = detOid(500_000 + idx);
        const corpId = detOid(510_000 + idx);
        const bankId = detOid(520_000 + ci);
        characters.push({ _id: charId, cashOnHand: 50_000 });
        corporations.push({
          _id: corpId,
          name: `Bond Holder ${idx}`,
          liquidCapital: 100_000,
          liquidCurrencyCode: "USD",
        });
        if (bi === 0) {
          corporations.push({
            _id: bankId,
            name: `Claim Bank ${ci}`,
            liquidCapital: 10_000_000,
            bankCharter: {
              status: "active",
              currency: c.currency,
              charteredTurn: 1,
              cashReserves: 50_000_000,
              totalLoans: 0,
            },
          });
        }
        const holders: Document[] = [
          { characterId: charId, units: 2 + (bi % 3) },
          { corporationId: corpId, units: 1 + (bi % 2) },
        ];
        if (bi % 5 === 0) {
          holders.push({ bankId, charteredTurn: 1, units: 1 });
        }
        const totalUnits = holders.reduce((s, h) => s + Number(h.units), 0);
        bonds.push({
          _id: detOid(530_000 + idx),
          issuerType: "sovereign",
          corporationId: detOid(540_000),
          issuerName: `${c.countryId} Treasury`,
          countryId: c.countryId,
          currencyCode: c.currency,
          faceValue,
          couponRate: 4,
          maturityTurns: 48,
          issuedAtTurn: 0,
          maturityTurn: turn,
          marketPrice: 1,
          totalIssued: totalUnits * faceValue,
          publicFloat: 0,
          centralBankHoldings: 0,
          holders,
          defaulted: false,
          defaultedAtTurn: null,
          matured: false,
          createdAt: FROZEN_NOW,
          updatedAt: FROZEN_NOW,
        });
      }
    }

    await insertInBatches(db, "federalBudget", budgets);
    await insertInBatches(db, "centralBanks", [...centralBanks.values()]);
    await insertInBatches(db, "bondMarketPools", [...pools.values()]);
    await insertInBatches(db, "depositInsuranceFunds", [...funds.values()]);
    await insertInBatches(db, "exchangeRates", [...fxRates.values()]);
    await insertInBatches(db, "characters", characters);
    await insertInBatches(db, "corporations", corporations);
    await insertInBatches(db, "indexFunds", indexFunds);
    await insertInBatches(db, "npps", npps);
    await insertInBatches(db, "bonds", bonds);

    return { turn, now: FROZEN_NOW, meta: { bonds } };
  },
  async run(context) {
    const mod = await importTargetModule<{
      settleSovereignBondMaturityBond: (input: Record<string, unknown>) => Promise<unknown>;
    }>(context.cwd, "src/lib/bonds/sovereignMaturityBond.ts");
    const db = context.db!;
    const turn = context.fixture.turn;
    const bonds = (context.fixture.meta.bonds ?? []) as Array<Record<string, unknown>>;
    const budgetsWithBankClaims = new Set<string>();
    const faceValue = 1_000;
    let settled = 0;

    for (const bond of bonds) {
      const country = MATURITY_COUNTRIES.find((c) => c.countryId === bond.countryId)!;
      const holders = (bond.holders ?? []) as Array<Record<string, unknown>>;
      const holderLegs: Array<Record<string, unknown>> = [];
      let nonBankRepaymentLocal = 0;
      let bankUnits = 0;
      for (const h of holders) {
        const units = Number(h.units ?? 0);
        if (h.bankId) {
          bankUnits += units;
          continue;
        }
        const faceLocal = units * faceValue;
        nonBankRepaymentLocal += faceLocal;
        if (h.characterId) {
          holderLegs.push({
            collection: "characters",
            filter: { _id: h.characterId },
            path: "cashOnHand",
            amount: faceLocal,
            currencyCode: country.currency,
            localPerAnchor: country.anchorRate,
            note: "Pay matured sovereign bond to character",
          });
        } else if (h.corporationId) {
          holderLegs.push({
            collection: "corporations",
            filter: { _id: h.corporationId },
            path: "liquidCapital",
            amount: faceLocal / country.anchorRate,
            currencyCode: "USD",
            localPerAnchor: 1,
            note: "Pay matured sovereign bond to corporation",
          });
        }
      }
      const res = await mod.settleSovereignBondMaturityBond({
        db,
        bond,
        plan: {
          treasuryValuation: { anchorRate: country.anchorRate, currencyCode: country.currency },
          currencyCode: country.currency,
          bankUnits,
          nonBankRepaymentLocal,
          holderLegs,
          maturityEntries: [],
        },
        turn,
        now: context.fixture.now,
        countryId: country.countryId,
        budgetId: country.budgetId,
        bondCcy: country.currency,
        budgetsWithBankClaims,
        consolidateRollover: true,
      });
      if (res) settled += 1;
    }
    return { settled, totalBonds: bonds.length };
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 5. banking-recovery
// ---------------------------------------------------------------------------
const bankingRecoverySlice: SliceDefinition = {
  name: "banking-recovery",
  mode: "mongo",
  targetPhase: "bankingTurn",
  targetSubstep: "recovery",
  readCollections: ["corporations", "bankMoneyMoves", "gameConfig"],
  writeCollections: ["corporations", "bankMoneyMoves", "bankingTelemetry"],
  ignoreFields: {
    // Backoff scheduling fields govern retry cadence only, not financial state.
    bankMoneyMoves: [
      "recoveryAttempts",
      "nextRecoveryTurn",
      "lastRecoveryAttemptTurn",
      "lastRecoveryError",
    ],
  },
  turnsPerRun: 2,
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) return { turn, now: FROZEN_NOW, meta: {} };

    const corps: Document[] = [];
    for (let i = 0; i < 2_050; i++) {
      corps.push({
        _id: detOid(600_000 + i),
        name: `Corp ${i}`,
        countryId: "US",
        liquidCapital: 1_000_000,
        liquidCurrencyCode: "USD",
      });
    }
    await insertInBatches(db, "corporations", corps);

    const moves: Document[] = [];
    // 250 stuck partial moves with 40 unapplied legs referencing missing targets.
    for (let i = 0; i < 250; i++) {
      const legs = Array.from({ length: 40 }, (_, li) => ({
        kind: "credit",
        applied: false,
        collection: "characters",
        filter: { _id: detOid(900_000 + i * 100 + li) },
        path: "cashOnHand",
        amount: 100,
      }));
      moves.push({
        _id: `stuck-partial:${i}`,
        kind: "sovereign_coupon_funded_payout",
        turn: turn - 10 - (i % 20),
        status: "partial",
        legs,
        createdAt: new Date(FROZEN_CLOCK_MS - (250 - i) * 1000),
      });
    }
    // 50 applied-unprojected rows.
    for (let i = 0; i < 50; i++) {
      moves.push({
        _id: `unprojected:${i}`,
        kind: "loan_service",
        turn: turn - 5,
        status: "applied",
        legs: [],
        projections: [{ applied: true }],
        createdAt: new Date(FROZEN_CLOCK_MS - 500_000 - i * 1000),
      });
    }
    // 20,000 settled background moves.
    for (let i = 0; i < 20_000; i++) {
      moves.push({
        _id: `settled-bg:${i}`,
        kind: "deposit_flow",
        turn: turn - (i % 100) - 1,
        status: "applied",
        projectionsCompletedAt: FROZEN_NOW,
        createdAt: new Date(FROZEN_CLOCK_MS - 1_000_000 - i * 10),
      });
    }
    await insertInBatches(db, "bankMoneyMoves", moves);
    await stringIdCollection(db, "gameConfig").insertOne({ _id: "default", simSandbox: true });
    return { turn, now: FROZEN_NOW, meta: {} };
  },
  async ensureIndexes(db, cwd) {
    await tryRunIndexSeeder(cwd, "src/lib/admin/seed/indexes/banking.ts", "seedBankingIndexes", db);
  },
  async explainQueries(db, fixture) {
    return [
      await explainFind(
        db,
        "unfinishedPartialMoves",
        "bankMoneyMoves",
        { status: { $in: ["open", "partial"] }, turn: { $lt: fixture.turn } },
        { sort: { createdAt: 1 }, limit: 200 }
      ),
      await explainFind(db, "appliedUnprojectedMoves", "bankMoneyMoves", {
        status: "applied",
        "projections.0": { $exists: true },
        projectionsCompletedAt: null,
      }),
    ];
  },
  async run(context) {
    const mod = await importTargetModule<{
      recoverBankingSettlements: (db: Db, turn: number) => Promise<Record<string, unknown>>;
    }>(context.cwd, "src/lib/banking/recovery.ts");
    const db = context.db!;
    const t1 = await mod.recoverBankingSettlements(db, context.fixture.turn);
    const t2 = await mod.recoverBankingSettlements(db, context.fixture.turn + 1);
    return {
      turn1: {
        resumed: (t1.resumedSettlements as unknown[] | undefined)?.length ?? 0,
        stillPartial: (t1.stillPartial as unknown[] | undefined)?.length ?? 0,
      },
      turn2: {
        resumed: (t2.resumedSettlements as unknown[] | undefined)?.length ?? 0,
        stillPartial: (t2.stillPartial as unknown[] | undefined)?.length ?? 0,
      },
    };
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 6. banking-loans
// ---------------------------------------------------------------------------
const bankingLoansSlice: SliceDefinition = {
  name: "banking-loans",
  mode: "mongo",
  targetPhase: "bankingTurn",
  targetSubstep: "loans",
  readCollections: [
    "corporations",
    "characters",
    "bankLoans",
    "centralBanks",
    "bankCharterHistory",
    "depositInsuranceFunds",
    "gameConfig",
  ],
  writeCollections: [
    "corporations",
    "characters",
    "bankLoans",
    "centralBanks",
    "bankMoneyMoves",
    "depositInsuranceFunds",
    "financialTxLog",
  ],
  ignoreFields: {
    // Wall-clock projection timestamps and auto-generated tx-log ObjectIds vary per run.
    bankMoneyMoves: ["appliedAt", "claimedAt", "projectionsCompletedAt"],
    financialTxLog: ["_id"],
  },
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) return { turn, now: FROZEN_NOW, meta: { activeBankIds: [] } };

    const activeBankCount = 12;
    const deadBankCount = 3;
    const activeBankIds = Array.from({ length: activeBankCount }, (_, i) => detOid(700_000 + i));
    const deadBankIds = Array.from({ length: deadBankCount }, (_, i) => detOid(701_000 + i));
    const poolBalance = 2_500_000_000_000;

    await stringIdCollection(db, "centralBanks").insertOne({
      _id: "US",
      externalBroadMoney: poolBalance,
      reserveBalance: 0,
      primeRate: 5,
    });
    await stringIdCollection(db, "depositInsuranceFunds").insertOne({ _id: "USD", balance: 0 });
    await stringIdCollection(db, "gameConfig").insertOne({ _id: "default", simSandbox: true });

    const corps: Document[] = [];
    const chars: Document[] = [];
    const loans: Document[] = [];
    const history: Document[] = [];

    for (let i = 0; i < activeBankCount; i++) {
      const bankId = activeBankIds[i];
      // Use a representable tranche here so baseline can complete for perf comparison;
      // sub-cent retirement is covered directly by npcBulkLoanPrecision.test.ts.
      const outstanding = 60_000_000 + i * 500_000;
      corps.push({
        _id: bankId,
        name: `Active Bank ${i}`,
        countryId: "US",
        liquidCapital: 10_000_000,
        liquidCurrencyCode: "USD",
        bankCharter: {
          status: "active",
          currency: "USD",
          charteredTurn: 1,
          cashReserves: 50_000_000,
          totalLoans: outstanding + 500_000,
        },
      });
      // One household bulk tranche per active bank (index 0 tests sub-cent tranche).
      loans.push({
        _id: detOid(710_000 + i),
        bankCorporationId: bankId,
        charteredTurn: 1,
        borrowerType: "npcBulk",
        currency: "USD",
        principal: outstanding,
        outstanding,
        ratePercent: 4,
        status: "current",
        originatedTurn: 1,
      });
      // Named character borrower loans.
      for (let li = 0; li < 5; li++) {
        const charId = detOid(720_000 + i * 10 + li);
        chars.push({
          _id: charId,
          name: `Borrower ${i}-${li}`,
          cashOnHand: 500_000,
          currencyBalances: { personal: { USD: 500_000 } },
        });
        loans.push({
          _id: detOid(730_000 + i * 10 + li),
          bankCorporationId: bankId,
          charteredTurn: 1,
          borrowerType: "character",
          borrowerId: charId,
          currency: "USD",
          principal: 100_000,
          outstanding: 80_000,
          ratePercent: 5,
          monthlyPayment: 2_500,
          status: "current",
          originatedTurn: 5,
          termTurns: 48,
        });
      }
    }

    for (let i = 0; i < deadBankCount; i++) {
      const bankId = deadBankIds[i];
      corps.push({
        _id: bankId,
        name: `Dead Bank ${i}`,
        countryId: "US",
        liquidCapital: 0,
        liquidCurrencyCode: "USD",
        bankCharter: {
          status: "failed",
          currency: "USD",
          charteredTurn: 1,
          failedTurn: turn - 10,
          depositorsResolvedTurn: turn - 8,
          cashReserves: 0,
          totalLoans: 100_000,
        },
      });
      history.push({
        _id: detOid(740_000 + i),
        corporationId: bankId,
        charter: {
          type: "commercial",
          status: "failed",
          currency: "USD",
          charteredTurn: 1,
          failedTurn: turn - 10,
          depositorsResolvedTurn: turn - 8,
        },
      });
      const charId = detOid(750_000 + i);
      chars.push({
        _id: charId,
        name: `Dead Borrower ${i}`,
        cashOnHand: 200_000,
        currencyBalances: { personal: { USD: 200_000 } },
      });
      loans.push({
        _id: detOid(760_000 + i),
        bankCorporationId: bankId,
        charteredTurn: 1,
        borrowerType: "character",
        borrowerId: charId,
        currency: "USD",
        principal: 50_000,
        outstanding: 40_000,
        ratePercent: 5,
        monthlyPayment: 1_500,
        status: "current",
        originatedTurn: 2,
        termTurns: 48,
      });
    }

    await insertInBatches(db, "corporations", corps);
    await insertInBatches(db, "characters", chars);
    await insertInBatches(db, "bankLoans", loans);
    await insertInBatches(db, "bankCharterHistory", history);

    return {
      turn,
      now: FROZEN_NOW,
      meta: {
        activeBankIds: activeBankIds.map((id) => id.toHexString()),
        poolBalance,
      },
    };
  },
  async run(context) {
    const db = context.db!;
    const turn = context.fixture.turn;
    const namedMod = await importTargetModule<{
      serviceNamedLoanBook: (
        db: Db,
        turn: number,
        corp: { _id: ObjectId; name: string },
        currency: string,
        charteredTurn: number
      ) => Promise<unknown>;
    }>(context.cwd, "src/lib/banking/namedLoanBook.ts");
    const bulkMod = await importTargetModule<{
      loadNpcBulkInputs: (
        db: Db,
        turn: number,
        banks: Array<{ bankId: ObjectId; charteredTurn: number }>
      ) => Promise<Map<string, unknown>>;
      settleNpcBulkBookWave: (
        db: Db,
        turn: number,
        requests: unknown[],
        canBatch: boolean
      ) => Promise<unknown[]>;
    }>(context.cwd, "src/lib/banking/npcBulkLoanService.ts");
    const deadMod = await importTargetModule<{
      processDeadBankLoans: (
        db: Db,
        turn: number,
        serviceLoan: () => Promise<Record<string, unknown>>
      ) => Promise<unknown>;
    }>(context.cwd, "src/lib/banking/deadBankLoans.ts");

    const activeIds = ((context.fixture.meta.activeBankIds as string[]) ?? []).map(
      (hex) => new ObjectId(hex)
    );
    const poolBalance = Number(context.fixture.meta.poolBalance ?? 0);

    const namedResults = [];
    for (let i = 0; i < activeIds.length; i++) {
      namedResults.push(
        await namedMod.serviceNamedLoanBook(
          db,
          turn,
          { _id: activeIds[i], name: `Active Bank ${i}` },
          "USD",
          1
        )
      );
    }

    const cb = { externalBroadMoney: poolBalance };
    const requestsBase = activeIds.map((bankId, i) => ({
      bankId,
      charteredTurn: 1,
      currency: "USD",
      lendingRatePercent: 4,
      interestEntries: [],
      state: {
        cashReserves: 50_000_000,
        totalLoans: (i === 0 ? 0.004 : 60_000_000 + i * 500_000) + 500_000,
        cbDocId: "US",
        cb,
        bankName: `Active Bank ${i}`,
        primeRatePercent: 4,
        loanFundingCapacity: 0,
        requiredReserves: 0,
      },
    }));
    const inputs = await bulkMod.loadNpcBulkInputs(db, turn, requestsBase);
    const bulkResults = await bulkMod.settleNpcBulkBookWave(
      db,
      turn,
      requestsBase.map((r) => ({ ...r, preloaded: inputs.get(r.bankId.toHexString()) })),
      true
    );

    const deadSummary = await deadMod.processDeadBankLoans(db, turn, async () => ({
      collected: 0,
      interestCollected: 0,
      principalRepaid: 0,
      writtenOff: 0,
    }));

    return {
      namedCount: namedResults.length,
      bulkCount: bulkResults.length,
      deadSummary,
    };
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 7. corp-cash-writes
// ---------------------------------------------------------------------------
const corpCashWritesSlice: SliceDefinition = {
  name: "corp-cash-writes",
  mode: "mongo",
  targetPhase: "corporationTurn",
  targetSubstep: "cashWrites",
  readCollections: ["corporations", "corporateSectors", "corporationTurnJournal"],
  writeCollections: ["corporations", "corporateSectors", "corporationTurnJournal"],
  ignoreFields: {
    // Internal chunk encoding layout can differ if chunk sizes change; final docs are verified.
    corporationTurnJournal: ["payload"],
  },
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) return { turn, now: FROZEN_NOW, meta: {} };

    const corps: Document[] = Array.from({ length: 2_000 }, (_, i) => ({
      _id: detOid(800_000 + i),
      name: `Corp ${i}`,
      liquidCapital: 1_000_000 + i * 100,
      liquidCurrencyCode: "USD",
      countryId: "US",
      turnReports: [],
    }));
    const sectors: Document[] = Array.from({ length: 12_000 }, (_, i) => ({
      _id: detOid(810_000 + i),
      corporationId: detOid(800_000 + (i % 2_000)),
      sectorType: i % 2 === 0 ? "manufacturing" : "retail",
      revenue: 50_000 + i,
      cashReserve: 10_000,
      reports: [],
    }));
    await insertInBatches(db, "corporations", corps);
    await insertInBatches(db, "corporateSectors", sectors);
    return { turn, now: FROZEN_NOW, meta: { corpCount: 2_000, sectorCount: 12_000 } };
  },
  async run(context) {
    const db = context.db!;
    const turn = context.fixture.turn;
    const mergeMod = await importTargetModule<{
      mergeCorporationCashOps: <Op extends object>(ops: readonly Op[]) => Op[];
    }>(context.cwd, "src/lib/turn/corporation/mergeCorporationCashOps.ts");
    const journalMod = await importTargetModule<{
      applyJournaledOps: <Op extends object>(
        ctx: { db: Db; stage: number; turn: number },
        step: string,
        ops: readonly Op[],
        apply: (chunk: Op[]) => Promise<void>
      ) => Promise<string>;
    }>(context.cwd, "src/lib/turn/corporation/resume/journal.ts");
    const bulkMod = await importTargetModule<{
      partitionedBulkWrite: <T extends Document>(
        collection: ReturnType<Db["collection"]>,
        ops: AnyBulkWriteOperation<T>[]
      ) => Promise<void>;
    }>(context.cwd, "src/lib/turn/corporation/partitionedBulkWrite.ts");

    const corpOps: AnyBulkWriteOperation<Document>[] = [];
    for (let i = 0; i < 2_000; i++) {
      const id = detOid(800_000 + (i % 1_000));
      if (i % 10 === 0) {
        corpOps.push({
          updateOne: {
            filter: { _id: id, liquidCapital: { $gte: 100 } },
            update: { $inc: { liquidCapital: -50 } },
          },
        });
      } else {
        corpOps.push({
          updateOne: {
            filter: { _id: id },
            update: { $inc: { liquidCapital: 125 + (i % 7) } },
          },
        });
      }
    }

    const sectorOps: AnyBulkWriteOperation<Document>[] = [];
    for (let i = 0; i < 12_000; i++) {
      const id = detOid(810_000 + i);
      sectorOps.push({
        updateOne: {
          filter: { _id: id },
          update: {
            $inc: { cashReserve: 100 + (i % 5) },
            $push: { reports: { turn, profit: 100 + (i % 5) } },
          } as Document,
        },
      });
    }

    const mergedCorpOps = mergeMod.mergeCorporationCashOps(corpOps);
    const ctx = { db, stage: 2, turn };
    const corpJournalStatus = await journalMod.applyJournaledOps(
      ctx,
      "corpCash",
      mergedCorpOps,
      (chunk) => bulkMod.partitionedBulkWrite(db.collection("corporations"), chunk)
    );
    const sectorJournalStatus = await journalMod.applyJournaledOps(
      ctx,
      "sectors",
      sectorOps,
      (chunk) => bulkMod.partitionedBulkWrite(db.collection("corporateSectors"), chunk)
    );
    return {
      rawCorpOps: corpOps.length,
      mergedCorpOps: mergedCorpOps.length,
      sectorOps: sectorOps.length,
      corpJournalStatus,
      sectorJournalStatus,
    };
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 8. corp-merger-review
// ---------------------------------------------------------------------------
const corpMergerReviewSlice: SliceDefinition = {
  name: "corp-merger-review",
  mode: "mongo",
  targetPhase: "corporationTurn",
  targetSubstep: "mergerReview",
  readCollections: [
    "corporations",
    "corporateSectors",
    "states",
    "federalBudget",
    "exchangeRates",
    "gameConfig",
  ],
  writeCollections: [
    "corporations",
    "federalBudget",
    "bankMoneyMoves",
    "financialTxLog",
    "notifications",
  ],
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) return { turn, now: FROZEN_NOW, meta: {} };

    const countries = ["US", "UK", "DE", "FR", "JP"];
    const states: Document[] = Array.from({ length: 120 }, (_, i) => ({
      _id: `state_${i}`,
      countryId: countries[i % countries.length],
      name: `State ${i}`,
    }));
    const budgets: Document[] = countries.map((countryId) => ({
      _id: BUDGET_ID(countryId),
      countryId,
      currencyCode: COUNTRY_CURRENCIES[countryId] ?? "USD",
      treasuryCashLocal: 5_000_000_000,
      treasuryBalance: 0,
    }));
    const fxRates: Document[] = [
      { _id: "USD", currencyCode: "USD", rateToUsd: 1, localPerAnchor: 1 },
      { _id: "GBP", currencyCode: "GBP", rateToUsd: 1.3, localPerAnchor: 1.3 },
      { _id: "EUR", currencyCode: "EUR", rateToUsd: 1.1, localPerAnchor: 1.1 },
      { _id: "JPY", currencyCode: "JPY", rateToUsd: 150, localPerAnchor: 150 },
    ];
    const corps: Document[] = [];
    for (let i = 0; i < 2_050; i++) {
      const countryId = countries[i % countries.length];
      corps.push({
        _id: detOid(850_000 + i),
        name: `Merger Corp ${i}`,
        countryId,
        liquidCurrencyCode: COUNTRY_CURRENCIES[countryId] ?? "USD",
        liquidCapital: 500_000_000,
        totalShares: 1_000,
        shareholders: [],
        ...(i < 8
          ? {
              pendingDivestiture: {
                reviewId: detOid(860_000 + i),
                countryId,
                sectorType: "manufacturing",
                thresholdPercent: 25,
                dueTurn: turn - 3,
              },
            }
          : {}),
      });
    }
    const sectors: Document[] = Array.from({ length: 8_000 }, (_, i) => {
      const corpIdx = i < 400 ? i % 8 : i % 2_050;
      const stateIdx = i % 120;
      return {
        _id: detOid(870_000 + i),
        corporationId: detOid(850_000 + corpIdx),
        stateId: `state_${stateIdx}`,
        sectorType: i < 1_000 ? "manufacturing" : i % 2 === 0 ? "manufacturing" : "retail",
        revenue: i < 400 ? 500_000 : 100_000,
      };
    });

    await insertInBatches(db, "states", states);
    await insertInBatches(db, "federalBudget", budgets);
    await insertInBatches(db, "exchangeRates", [...fxRates.values()]);
    await insertInBatches(db, "corporations", corps);
    await insertInBatches(db, "corporateSectors", sectors);
    await stringIdCollection(db, "gameConfig").insertOne({ _id: "default", simSandbox: true });
    return { turn, now: FROZEN_NOW, meta: {} };
  },
  async run(context) {
    const mod = await importTargetModule<{
      fineOverdueDivestitures: (db: Db, currentTurn: number) => Promise<unknown>;
    }>(context.cwd, "src/lib/corporations/mergerReview/lifecycle.ts");
    return mod.fineOverdueDivestitures(context.db!, context.fixture.turn);
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 9. corp-buyer-trades (offline)
// ---------------------------------------------------------------------------
const corpBuyerTradesSlice: SliceDefinition = {
  name: "corp-buyer-trades",
  mode: "offline",
  targetPhase: "corporationTurn",
  targetSubstep: "producerMarket.close.buyerTrades",
  readCollections: [],
  writeCollections: [],
  async seedFixture(_db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    const fillCount = 250_000;
    const bookCount = 80;
    const trackedBooks = 8; // 10% of books have tracked group/material buyers
    const offers = Array.from({ length: bookCount }, (_, i) => ({
      id: `off-${i}`,
      accountId: `seller-${i}`,
      commodity: `good-${i % 10}`,
      book: `book-${i}`,
      units: fillCount,
      unitPrice: 10 + (i % 7),
    }));
    const orders = Array.from({ length: 1_600 }, (_, i) => {
      const bookIdx = i % bookCount;
      const isTracked = bookIdx < trackedBooks;
      return {
        id: `ord-${i}`,
        accountId: isTracked ? `tracked-buyer-${bookIdx}` : `other-buyer-${i % 40}`,
        commodity: `good-${bookIdx % 10}`,
        book: `book-${bookIdx}`,
        units: 1_000,
        maximumUnitPrice: 20,
      };
    });
    const fills = Array.from({ length: fillCount }, (_, i) => ({
      offerId: `off-${i % bookCount}`,
      orderId: `ord-${i % orders.length}`,
      units: 1 + (i % 3),
      unitPrice: 10 + (i % 7),
      kind: "sale" as const,
    }));
    const trackedBuyers = Array.from({ length: trackedBooks }, (_, i) => `tracked-buyer-${i}`);
    return {
      turn,
      now: FROZEN_NOW,
      meta: {
        receipt: { turn, offers, orders, fills, tradeCount: fillCount },
        trackedBuyers,
      },
    };
  },
  async run(context) {
    const mod = await importTargetModule<{
      collectBuyerTrades: (
        receipt: unknown,
        ...collectors: Array<{
          buyers: Iterable<string>;
          visit: (
            sale: number,
            offer: number,
            order: number,
            units: number,
            price: number,
            amount: number
          ) => void;
        }>
      ) => void;
    }>(context.cwd, "src/lib/market/producerMarket/collectBuyerTrades.ts");
    const receipt = context.fixture.meta.receipt;
    const trackedBuyers = (context.fixture.meta.trackedBuyers as string[]) ?? [];
    const totals = new Map<string, { units: number; spend: number; hits: number }>();
    const visits = { count: 0 };

    const collector = {
      buyers: trackedBuyers,
      visit(
        _sale: number,
        _offer: number,
        order: number,
        units: number,
        _price: number,
        amount: number
      ) {
        const key = String(order % trackedBuyers.length);
        const cur = totals.get(key) ?? { units: 0, spend: 0, hits: 0 };
        cur.units += units;
        cur.spend += amount;
        cur.hits += 1;
        totals.set(key, cur);
        visits.count += 1;
      },
    };
    mod.collectBuyerTrades(receipt, collector);
    return { visits: visits.count, totals };
  },
  captureState(db, result, options) {
    return captureWriteState(db, [], result, options, this.ignoreFields);
  },
};

// ---------------------------------------------------------------------------
// 10. stock-exchange-snapshot
// ---------------------------------------------------------------------------
const stockExchangeSnapshotSlice: SliceDefinition = {
  name: "stock-exchange-snapshot",
  mode: "mongo",
  targetPhase: "stockExchangeSnapshot",
  targetSubstep: "prepare",
  readCollections: [
    "corporations",
    "characters",
    "imperialCharacters",
    "npps",
    "corporationHistory",
  ],
  writeCollections: ["corporations"],
  async seedFixture(db, options) {
    const turn = options.turn ?? DEFAULT_SLICE_TURN;
    if (!db) return { turn, now: FROZEN_NOW, meta: {} };
    if (options.copiedFromSource) return { turn, now: FROZEN_NOW, meta: {} };

    const corpCount = 2_050;
    const corps: Document[] = [];
    const chars: Document[] = [];
    const npps: Document[] = [];
    const history: Document[] = [];

    for (let i = 0; i < corpCount; i++) {
      const corpId = detOid(900_000 + i);
      const isNpp = i % 5 === 0;
      const ceoId = detOid(910_000 + i);
      if (isNpp) {
        npps.push({ _id: ceoId, name: `NPP CEO ${i}`, sequentialId: i });
      } else {
        chars.push({ _id: ceoId, name: `CEO ${i}`, sequentialId: i });
      }
      corps.push({
        _id: corpId,
        name: `Public Corp ${i}`,
        sequentialId: i + 1,
        tickerSymbol: `C${String(i).padStart(4, "0")}`,
        type: i % 2 === 0 ? "manufacturing" : "retail",
        countryId: COUNTRY_CODES[i % COUNTRY_CODES.length],
        liquidCurrencyCode: COUNTRY_CURRENCIES[COUNTRY_CODES[i % COUNTRY_CODES.length]] ?? "USD",
        sharePrice: 100 + (i % 50),
        totalShares: 1_000_000,
        publicFloat: 500_000,
        isPrivate: false,
        hiddenFromExchange: i < 5,
        ...(i < 5 ? { lastIpoTurn: turn - 2 } : {}),
        ceoId,
        ceoType: isNpp ? "npp" : "character",
        createdAt: new Date(FROZEN_CLOCK_MS - i * 1_000),
      });
      for (const offset of [0, 1, 24, 48]) {
        history.push({
          _id: detOid(920_000 + i * 10 + offset),
          corporationId: corpId,
          turn: Math.max(1, turn - offset),
          sharePrice: 95 + offset + (i % 10),
          totalShares: 1_000_000,
          createdAt: FROZEN_NOW,
        });
      }
    }

    await insertInBatches(db, "characters", chars);
    await insertInBatches(db, "npps", npps);
    await insertInBatches(db, "corporations", corps);
    await insertInBatches(db, "corporationHistory", history);
    return { turn, now: FROZEN_NOW, meta: {} };
  },
  async run(context) {
    const mod = await importTargetModule<{
      prepareExchangeSnapshots: (
        currentTurn: number,
        db?: Db
      ) => Promise<{
        kind: string;
        context?: { corpIds: ObjectId[]; loadCeoMap: () => Promise<Map<string, unknown>> };
      }>;
    }>(context.cwd, "src/lib/stockExchange/prepareExchangeSnapshots.ts");
    const prepared = await mod.prepareExchangeSnapshots(context.fixture.turn, context.db!);
    if (prepared.kind === "early" || !prepared.context) {
      return { kind: "early", count: 0, ceoCount: 0 };
    }
    const ceoMap = await prepared.context.loadCeoMap();
    return {
      kind: prepared.kind,
      count: prepared.context.corpIds.length,
      ceoCount: ceoMap.size,
      firstTenIds: prepared.context.corpIds.slice(0, 10).map((id) => id.toHexString()),
    };
  },
  captureState(db, result, options) {
    return captureWriteState(db, this.writeCollections, result, options, this.ignoreFields);
  },
};

export const SLICES: readonly SliceDefinition[] = [
  treasuryPrepareSlice,
  bondCouponFeesSlice,
  bondRecoverySlice,
  bondRemainingSlice,
  bankingRecoverySlice,
  bankingLoansSlice,
  corpCashWritesSlice,
  corpMergerReviewSlice,
  corpBuyerTradesSlice,
  stockExchangeSnapshotSlice,
];

const SLICE_MAP = new Map(SLICES.map((slice) => [slice.name, slice]));

export function listSlices(): readonly SliceDefinition[] {
  return SLICES;
}

export function getSlice(name: string): SliceDefinition | undefined {
  return SLICE_MAP.get(name);
}

/** Generate a temp path for persisting a canonical state JSON dump on mismatch. */
export function tempCanonicalPath(sliceName: string, side: string): string {
  return join(tmpdir(), `ahd-turn-proof-${sliceName}-${side}-${Date.now()}.json`);
}

/** Compute up to `limit` human-readable field diffs between two canonical JSON files. */
export function diffCanonicalValues(left: unknown, right: unknown, limit = 20): string[] {
  const diffs: string[] = [];
  const walk = (prefix: string, a: unknown, b: unknown) => {
    if (diffs.length >= limit) return;
    if (a === b) return;
    if (typeof a === "number" && typeof b === "number") {
      if (Math.abs(a - b) > 1e-6) diffs.push(`${prefix}: ${a} != ${b}`);
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) {
        diffs.push(`${prefix}: length ${a.length} != ${b.length}`);
        return;
      }
      for (let i = 0; i < a.length; i++) {
        walk(`${prefix}[${i}]`, a[i], b[i]);
        if (diffs.length >= limit) return;
      }
      return;
    }
    if (a && b && typeof a === "object" && typeof b === "object") {
      const ra = a as Record<string, unknown>;
      const rb = b as Record<string, unknown>;
      const keys = [...new Set([...Object.keys(ra), ...Object.keys(rb)])].sort();
      for (const k of keys) {
        walk(prefix ? `${prefix}.${k}` : k, ra[k], rb[k]);
        if (diffs.length >= limit) return;
      }
      return;
    }
    diffs.push(`${prefix}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  };
  walk("", left, right);
  return diffs;
}
