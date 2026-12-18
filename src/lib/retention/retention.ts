import { randomUUID } from "node:crypto";
import { BSON } from "mongodb";
import { buildArchivedDeletionFilter } from "./rules/archivedDeletionFilter";
import { keepDownsampleTurn, type DownsampleCohort } from "./rules/downsample";
/**
 * Retention orchestrator: archive old history rows to R2, then delete or
 * downsample them per {@link RETENTION_POLICIES}.
 *
 * Safety invariants:
 *  - DRY-RUN by default: returns a manifest and performs NO writes.
 *  - Execution only deletes rows from verified archives.
 *  - GUARD rows (each corp's latest / each character's earliest) are excluded
 *    from both archive and delete, so derived balances/cost-basis stay intact.
 */
import type { Collection, Db, Document } from "mongodb";
import type { GameIteration } from "@/lib/db/types/gameState";
import { retentionConfig } from "@/lib/config/retention";
import { runtimeConfig } from "@/lib/config/runtime";
import { getDb } from "@/lib/mongodb";
import { isR2ArchiveEnabled } from "@/lib/r2";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { archiveOldActionLogs } from "./actionLogs";
import { archiveDocs } from "./archive";
import { selectGuardedHistory, stillPrunableHistoryIds } from "./historyGuards";
import { boundedHistoryFilter } from "./historyPruneFilter";
import {
  RETENTION_POLICIES,
  RetentionMode,
  BOUNDED_RETENTION_ROWS_PER_PASS,
  DEFAULT_KEEP_EVERY_K,
  DOWNSAMPLE_ARCHIVE_KEY,
  type RetentionPolicy,
} from "./policy";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { retentionDownsampleStatesCollection } from "@/lib/db/repositories/retentionDownsampleStates";

const GUARD_TURN_INTERRUPTED = Symbol("guarded retention interrupted by a turn");
const DAY_MS = 86_400_000;
const CANDIDATE_COUNT_LIMIT_MS = 15_000;
const MAX_SNAPSHOT_COMMAND_BYTES = 4_000_000;
const WORLD_ID_PROJECTION = { resetWorldId: 1, worldEpochId: 1 };

type RetentionClock = {
  _id: string;
  currentTurn?: number;
  turn?: number;
  iteration?: GameIteration;
  isProcessing?: boolean;
  resetWorldId?: string;
  worldEpochId?: string;
};

function worldIdentity(
  state: Pick<RetentionClock, "resetWorldId" | "worldEpochId"> | null
): string {
  return state?.resetWorldId ?? state?.worldEpochId ?? "legacy";
}

export interface CollectionResult {
  collection: string;
  mode: RetentionMode;
  cutoff: number;
  cutoffUnit?: "epoch-ms";
  matchCount: number;
  guardProtectedCount: number;
  wouldArchive: number;
  wouldDelete: number;
  wouldKeep: number;
  archivedCount?: number;
  deletedCount?: number;
  archiveKeys?: string[];
  compacted?: boolean;
  batchLimit?: number;
  protectedBeforeTurn?: number;
  skipped?: "turn-processing" | "action-log-prune-disabled";
  reclaimedBytes?: number;
  error?: string;
}

export interface RetentionSummary {
  dryRun: boolean;
  currentTurn: number;
  r2Enabled: boolean;
  results: CollectionResult[];
}

/** Build the "older than the window" match filter for a policy. */
function oldFilter(
  policy: RetentionPolicy,
  cutoff: number | Date,
  now: number,
  msPerTurn: number
): Document {
  const base: Document = { [policy.timeKey]: { $lt: cutoff } };
  if (!policy.createdAtFallback || policy.windowTurns === undefined) return base;
  const fallbackField = policy.createdAtFallback === true ? "createdAt" : policy.createdAtFallback;
  const cutoffDate = new Date(now - policy.windowTurns * msPerTurn);
  return {
    $or: [
      base,
      {
        $and: [
          { $or: [{ [policy.timeKey]: null }, { [policy.timeKey]: { $exists: false } }] },
          { [fallbackField]: { $lt: cutoffDate } },
        ],
      },
    ],
  };
}

function countBoundedCandidates(collection: Collection, filter: Document, batchLimit: number) {
  return collection.countDocuments(filter, {
    limit: batchLimit,
    maxTimeMS: CANDIDATE_COUNT_LIMIT_MS,
  });
}

async function loadDownsampleCohort(
  db: Db,
  policy: RetentionPolicy,
  cutoff: number,
  worldId: string,
  preview: boolean
): Promise<DownsampleCohort> {
  const states = retentionDownsampleStatesCollection<DownsampleCohort & { _id: string }>(db);
  const id = { _id: `${worldId}:${policy.collection}` };
  // Legacy cohorts have no coverage marker. Freeze their entire turn range.
  const initial = {
    protectedBeforeTurn: Math.max(cutoff, 0),
    keepEveryK: policy.keepEveryK ?? DEFAULT_KEEP_EVERY_K,
  };
  const cohort = preview
    ? ((await states.findOne(id)) ?? initial)
    : await states.findOneAndUpdate(
        id,
        { $setOnInsert: initial },
        { upsert: true, returnDocument: "after", writeConcern: { w: "majority" } }
      );
  if (
    !cohort ||
    !Number.isSafeInteger(cohort.protectedBeforeTurn) ||
    !Number.isSafeInteger(cohort.keepEveryK) ||
    cohort.keepEveryK < 1
  ) {
    throw new Error("Invalid downsample cohort state");
  }
  return cohort;
}

function recordVerifiedPart(res: CollectionResult, key: string, count: number): void {
  res.archivedCount = (res.archivedCount ?? 0) + count;
  (res.archiveKeys ??= []).push(key);
}

async function compactCollection(db: Db, res: CollectionResult): Promise<void> {
  res.compacted = false;
  await db.command({ compact: res.collection });
  res.compacted = true;
}

async function applyArchivedSnapshots(
  snapshots: Document[],
  apply: (group: Document[]) => Promise<void>
): Promise<number> {
  let group: Document[] = [];
  let bytes = 0;
  let oversized = 0;
  for (const snapshot of snapshots) {
    const size = BSON.calculateObjectSize(snapshot) + 200;
    if (size > MAX_SNAPSHOT_COMMAND_BYTES) {
      oversized++;
      continue;
    }
    if (bytes + size > MAX_SNAPSHOT_COMMAND_BYTES) {
      await apply(group);
      group = [];
      bytes = 0;
    }
    group.push(snapshot);
    bytes += size;
  }
  if (group.length) await apply(group);
  return oversized;
}

const ARCHIVE_UNAVAILABLE =
  "Private R2 retention bucket or credentials missing. Refusing to delete without an archive";

async function runDownsample(
  db: Db,
  col: Collection,
  policy: RetentionPolicy,
  res: CollectionResult,
  worldId: string,
  dryRun: boolean,
  r2Enabled: boolean
): Promise<void> {
  const batchLimit = policy.batchLimit ?? BOUNDED_RETENTION_ROWS_PER_PASS;
  const { cutoff } = res;
  if (!Number.isSafeInteger(cutoff)) throw new Error("Invalid downsample cutoff");
  const cohort = await loadDownsampleCohort(db, policy, cutoff, worldId, dryRun || !r2Enabled);
  res.protectedBeforeTurn = cohort.protectedBeforeTurn;
  if (!dryRun && !r2Enabled) res.error = ARCHIVE_UNAVAILABLE;
  if (cutoff <= cohort.protectedBeforeTurn) return;

  const filter = {
    [policy.timeKey]: { $gte: cohort.protectedBeforeTurn, $lt: cutoff },
    [DOWNSAMPLE_ARCHIVE_KEY]: null,
  };
  const sort = { [policy.timeKey]: 1, _id: 1 } as const;
  const keep = (snapshot: Document) => keepDownsampleTurn(Number(snapshot[policy.timeKey]), cohort);
  const countCandidate = (snapshot: Document) => {
    res.matchCount++;
    res.wouldArchive++;
    if (keep(snapshot)) res.wouldKeep++;
    else res.wouldDelete++;
  };

  if (dryRun || !r2Enabled) {
    const candidates = col
      .find(filter, {
        projection: { _id: 0, [policy.timeKey]: 1 },
        maxTimeMS: CANDIDATE_COUNT_LIMIT_MS,
      })
      .sort(sort)
      .limit(batchLimit);
    for await (const candidate of candidates) countCandidate(candidate);
    return;
  }

  res.archivedCount = 0;
  res.deletedCount = 0;
  res.archiveKeys = [];
  await archiveDocs({
    db,
    dbName: db.databaseName,
    collection: policy.collection,
    filter,
    cutoff,
    worldId,
    maxRows: batchLimit,
    sort,
    onCandidate: countCandidate,
    onVerifiedPart: async (key, count) => {
      recordVerifiedPart(res, key, count);
      const state = await gameStateCollection<RetentionClock>(db).findOne(
        { _id: "current" },
        { projection: WORLD_ID_PROJECTION }
      );
      if (!state || worldIdentity(state) !== worldId) {
        throw new Error("World changed during downsample archival");
      }
    },
    onArchivedBatch: async (snapshots, key) => {
      let comparisonDeferred = 0;
      const oversized = await applyArchivedSnapshots(snapshots, async (group) => {
        const kept = group.filter(keep);
        const removed = group.filter((snapshot) => !keep(snapshot));
        if (kept.length) {
          const built = buildArchivedDeletionFilter(filter, kept);
          comparisonDeferred += built.deferredCount;
          if (built.includedSnapshots.length) {
            await col.updateMany(
              built.filter,
              { $set: { [DOWNSAMPLE_ARCHIVE_KEY]: key } },
              { writeConcern: { w: "majority" } }
            );
          }
        }
        if (removed.length) {
          const built = buildArchivedDeletionFilter(filter, removed);
          comparisonDeferred += built.deferredCount;
          if (built.includedSnapshots.length) {
            const result = await col.deleteMany(built.filter);
            res.deletedCount = (res.deletedCount ?? 0) + result.deletedCount;
          }
        }
      });
      if (oversized) res.error = "Downsample snapshot exceeds the Mongo write batch limit";
      else if (comparisonDeferred > 0) {
        res.error = `Archive comparison deferred for ${comparisonDeferred} snapshot(s)`;
      }
    },
  });
}

export async function runRetention(
  opts: { dryRun?: boolean; collections?: string[]; compact?: boolean } = {}
): Promise<RetentionSummary> {
  const dryRun = opts.dryRun ?? true;
  const db = await getDb();
  const now = Date.now();

  const gs = await gameStateCollection<RetentionClock>(db).findOne(
    { _id: "current" },
    {
      projection: {
        ...WORLD_ID_PROJECTION,
        currentTurn: 1,
        turn: 1,
        iteration: 1,
        isProcessing: 1,
      },
    }
  );
  const currentTurn = gs?.currentTurn ?? gs?.turn ?? 0;
  const checkGuardedTurn = async () => {
    const state = await gameStateCollection<Document>(db).findOne(
      { _id: "current" as never },
      { projection: { isProcessing: 1, currentTurn: 1, turn: 1, worldEpochId: 1, iteration: 1 } }
    );
    if (
      !state ||
      state.isProcessing ||
      (state.currentTurn ?? state.turn ?? 0) !== currentTurn ||
      String(state.worldEpochId ?? "") !== String(gs?.worldEpochId ?? "") ||
      state.iteration?.type !== gs?.iteration?.type ||
      state.iteration?.number !== gs?.iteration?.number
    ) {
      throw GUARD_TURN_INTERRUPTED;
    }
  };
  const msPerTurn = (await loadTurnLengthMinutes(db)) * 60_000;
  const r2Enabled = isR2ArchiveEnabled();

  const policies = RETENTION_POLICIES.filter(
    (p) => !opts.collections || opts.collections.includes(p.collection)
  );

  const results: CollectionResult[] = [];
  for (const policy of policies) {
    const days = policy.windowDays?.();
    const cutoff =
      days === undefined ? currentTurn - (policy.windowTurns ?? 0) : now - days * DAY_MS;
    const dateCutoff = days === undefined ? undefined : new Date(cutoff);
    const { batchLimit } = policy;
    const res: CollectionResult = {
      collection: policy.collection,
      mode: policy.mode,
      cutoff,
      ...(dateCutoff ? { cutoffUnit: "epoch-ms" as const } : {}),
      matchCount: 0,
      guardProtectedCount: 0,
      wouldArchive: 0,
      wouldDelete: 0,
      wouldKeep: 0,
      ...(batchLimit ? { batchLimit } : {}),
    };
    let reportDeletedProgress: (() => void) | undefined;
    try {
      if (batchLimit && gs?.isProcessing && (!dryRun || policy.guard)) {
        res.skipped = "turn-processing";
        results.push(res);
        continue;
      }

      if (policy.collection === "actionLogs") {
        res.batchLimit = retentionConfig.actionLogRowsPerPass();
        if (!retentionConfig.actionLogPruneEnabled() || runtimeConfig.singleplayer()) {
          res.skipped = "action-log-prune-disabled";
        } else if (!dryRun && gs?.isProcessing) {
          res.skipped = "turn-processing";
        } else if (!dryRun && !r2Enabled) {
          res.error = "Private R2 retention bucket or credentials missing";
        } else {
          const actions = await archiveOldActionLogs(db, { cutoff, now, dryRun });
          res.matchCount = actions.candidates;
          res.wouldArchive = actions.candidates;
          res.wouldDelete = actions.candidates;
          if (!dryRun) {
            res.archivedCount = actions.deleted;
            res.deletedCount = actions.deleted;
            res.archiveKeys = actions.actionArchiveKeys;
            res.reclaimedBytes = actions.reclaimedBytes;
            if (actions.comparisonDeferred > 0) {
              res.error = `Archive comparison deferred for ${actions.comparisonDeferred} action log snapshot(s)`;
            }
          }
        }
        results.push(res);
        continue;
      }

      const col = db.collection<Document>(policy.collection);
      if (policy.mode === RetentionMode.DOWNSAMPLE) {
        if (!gs) throw new Error("Downsample requires a world clock");
        await runDownsample(db, col, policy, res, worldIdentity(gs), dryRun, r2Enabled);
        if (opts.compact && !dryRun && !res.error) await compactCollection(db, res);
        results.push(res);
        continue;
      }

      const base =
        batchLimit && !dateCutoff
          ? await boundedHistoryFilter(db, policy.collection, cutoff, now, {
              iteration: gs?.iteration,
            })
          : oldFilter(policy, dateCutoff ?? cutoff, now, msPerTurn);
      const { guard, timeKey } = policy;
      if (policy.mode === RetentionMode.ARCHIVE_DELETE_GUARD && (!guard || !batchLimit)) {
        throw new Error("Guarded retention requires a guard and pass limit");
      }
      if (guard) await checkGuardedTurn();
      const selection =
        guard && batchLimit
          ? await selectGuardedHistory(col, guard, timeKey, cutoff, batchLimit)
          : null;
      const matchCount =
        selection?.old ??
        (batchLimit
          ? await countBoundedCandidates(col, base, batchLimit)
          : await col.countDocuments(base));
      res.matchCount = matchCount;

      const del = selection ? { $and: [base, { _id: { $in: selection.ids } }] } : base;
      const wouldDelete =
        selection?.ids.length ??
        (policy.mode === RetentionMode.ARCHIVE_DELETE ? matchCount : await col.countDocuments(del));

      res.wouldDelete = wouldDelete;
      res.wouldArchive = wouldDelete;
      res.wouldKeep = matchCount - wouldDelete;
      res.guardProtectedCount = selection?.protected ?? 0;

      if (dryRun || (batchLimit && wouldDelete === 0)) {
        results.push(res);
        continue;
      }

      if (!r2Enabled) {
        res.error = ARCHIVE_UNAVAILABLE;
        results.push(res);
        continue;
      }

      const stamp = `${new Date(now).toISOString().replaceAll(":", "-").replaceAll(".", "-")}-${randomUUID()}`;
      res.archivedCount = 0;
      res.deletedCount = 0;
      res.archiveKeys = [];
      let comparisonDeferred = 0;
      let deletedCount = 0;
      reportDeletedProgress = () => {
        if (deletedCount > 0) res.deletedCount = deletedCount;
      };
      await archiveDocs({
        db,
        dbName: db.databaseName,
        collection: policy.collection,
        filter: del,
        cutoff: dateCutoff ?? cutoff,
        stamp,
        ...(batchLimit ? { maxRows: batchLimit } : {}),
        onVerifiedPart: (key, count) => recordVerifiedPart(res, key, count),
        onArchivedBatch: async (snapshots) => {
          let currentFilter = del;
          if (guard) {
            const eligible = await stillPrunableHistoryIds(col, guard, timeKey, snapshots);
            if (!eligible.length) return;
            currentFilter = { $and: [base, { _id: { $in: eligible } }] };
          }
          await applyArchivedSnapshots(snapshots, async (group) => {
            if (guard) await checkGuardedTurn();
            const built = buildArchivedDeletionFilter(currentFilter, group);
            comparisonDeferred += built.deferredCount;
            if (built.includedSnapshots.length > 0) {
              const result = await col.deleteMany(built.filter);
              deletedCount += result.deletedCount ?? 0;
              res.deletedCount = deletedCount;
            }
          });
        },
      });

      if (comparisonDeferred > 0) {
        res.error = `Archive comparison deferred for ${comparisonDeferred} snapshot(s)`;
      }
      if (opts.compact && !batchLimit) await compactCollection(db, res);
    } catch (err) {
      reportDeletedProgress?.();
      if (err === GUARD_TURN_INTERRUPTED) {
        res.skipped = "turn-processing";
      } else {
        res.error = err instanceof Error ? err.message : String(err);
      }
    }
    results.push(res);
  }

  return { dryRun, currentTurn, r2Enabled, results };
}
