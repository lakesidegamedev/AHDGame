import { randomUUID } from "node:crypto";
import { BSON } from "mongodb";
import { archivedDeletionFilter } from "./rules/archivedDeletionFilter";
/**
 * Retention orchestrator: archive old history rows to R2, then delete or
 * downsample them per {@link RETENTION_POLICIES}.
 *
 * Safety invariants:
 *  - DRY-RUN by default: returns a manifest and performs NO writes.
 *  - Execution never deletes unless R2 is configured — we only remove rows we
 *    have successfully archived (recoverable).
 *  - GUARD rows (each corp's latest / each character's earliest) are excluded
 *    from both archive and delete, so derived balances/cost-basis stay intact.
 */
import type { Collection, Document } from "mongodb";
import type { GameIteration } from "@/lib/db/types/gameState";
import { retentionConfig } from "@/lib/config/retention";
import { runtimeConfig } from "@/lib/config/runtime";
import { getDb } from "@/lib/mongodb";
import { isR2ArchiveEnabled } from "@/lib/r2";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { archiveOldActionLogs } from "./actionLogs";
import { archiveDocs, ARCHIVE_DELETE_BATCH_SIZE } from "./archive";
import { selectGuardedHistory, stillPrunableHistoryIds } from "./historyGuards";
import { boundedHistoryFilter } from "./historyPruneFilter";
import {
  RETENTION_POLICIES,
  RetentionMode,
  DEFAULT_KEEP_EVERY_K,
  type RetentionPolicy,
} from "./policy";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

const GUARD_TURN_INTERRUPTED = Symbol("guarded retention interrupted by a turn");
const DAY_MS = 86_400_000;
const CANDIDATE_COUNT_LIMIT_MS = 15_000;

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

/** The exact filter of rows to DELETE for this policy (never includes guards). */
function deleteFilter(policy: RetentionPolicy, base: Document, cutoff: number): Document {
  switch (policy.mode) {
    case RetentionMode.ARCHIVE_DELETE:
      return base;
    case RetentionMode.ARCHIVE_DELETE_GUARD:
      throw new Error("Guarded retention must select candidates before deleting");
    case RetentionMode.DOWNSAMPLE: {
      const k = policy.keepEveryK ?? DEFAULT_KEEP_EVERY_K;
      // Keep rows whose turn is congruent to the cutoff mod K (~1/K kept);
      // delete the rest of the old rows.
      return {
        $and: [base, { $expr: { $ne: [{ $mod: [`$${policy.timeKey}`, k] }, cutoff % k] } }],
      };
    }
  }
}

function countBoundedCandidates(collection: Collection, filter: Document, batchLimit: number) {
  return collection.countDocuments(filter, {
    limit: batchLimit,
    maxTimeMS: CANDIDATE_COUNT_LIMIT_MS,
  });
}

export async function runRetention(
  opts: { dryRun?: boolean; collections?: string[]; compact?: boolean } = {}
): Promise<RetentionSummary> {
  const dryRun = opts.dryRun ?? true;
  const db = await getDb();
  const now = Date.now();

  const gs = (await gameStateCollection<Document>(db).findOne({ _id: "current" as never })) as {
    currentTurn?: number;
    turn?: number;
    iteration?: GameIteration;
    worldEpochId?: unknown;
    isProcessing?: boolean;
  } | null;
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
          }
        }
        results.push(res);
        continue;
      }

      const col = db.collection(policy.collection);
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

      const del = selection
        ? { $and: [base, { _id: { $in: selection.ids } }] }
        : deleteFilter(policy, base, cutoff);
      const wouldDelete =
        selection?.ids.length ??
        (policy.mode === RetentionMode.ARCHIVE_DELETE ? matchCount : await col.countDocuments(del));

      // For downsample we archive the FULL old window (full granular preserved);
      // otherwise the archived set is exactly the deleted set.
      const wouldArchive = policy.mode === RetentionMode.DOWNSAMPLE ? matchCount : wouldDelete;

      res.wouldDelete = wouldDelete;
      res.wouldArchive = wouldArchive;
      res.wouldKeep = matchCount - wouldDelete;
      res.guardProtectedCount = selection?.protected ?? 0;

      if (dryRun || (batchLimit && wouldArchive === 0)) {
        results.push(res);
        continue;
      }

      if (!r2Enabled) {
        res.error =
          "Private R2 retention bucket or credentials missing. Refusing to delete without an archive";
        results.push(res);
        continue;
      }

      const stamp = `${new Date(now).toISOString().replaceAll(":", "-").replaceAll(".", "-")}-${randomUUID()}`;
      const archiveSet = policy.mode === RetentionMode.DOWNSAMPLE ? base : del;
      let deletedCount = 0;
      const removeArchived = async (snapshots: Document[]) => {
        let currentDeleteFilter = del;
        if (guard) {
          const eligible = await stillPrunableHistoryIds(col, guard, timeKey, snapshots);
          if (!eligible.length) return;
          currentDeleteFilter = { $and: [base, { _id: { $in: eligible } }] };
        }
        let group: Document[] = [],
          bytes = 0;
        const removeGroup = async () => {
          if (guard && group.length > 0) await checkGuardedTurn();
          if (!group.length) return;
          const result = await col.deleteMany(archivedDeletionFilter(currentDeleteFilter, group));
          deletedCount += result.deletedCount ?? 0;
          group = [];
          bytes = 0;
        };
        for (const snapshot of snapshots) {
          const size = BSON.calculateObjectSize(snapshot) + 200;
          // A large document remains online rather than exceeding Mongo's command limit.
          if (size > 4_000_000) continue;
          if (group.length === ARCHIVE_DELETE_BATCH_SIZE || bytes + size > 4_000_000) {
            await removeGroup();
          }
          group.push(snapshot);
          bytes += size;
        }
        await removeGroup();
      };
      reportDeletedProgress = () => {
        if (deletedCount > 0) res.deletedCount = deletedCount;
      };
      const archived = await archiveDocs({
        db,
        dbName: db.databaseName,
        collection: policy.collection,
        filter: archiveSet,
        cutoff: dateCutoff ?? cutoff,
        stamp,
        ...(batchLimit ? { maxRows: batchLimit } : {}),
        onArchivedBatch: removeArchived,
      });
      res.archivedCount = archived.archivedCount;
      res.archiveKeys = archived.keys;

      res.deletedCount = deletedCount;
      if (opts.compact && !batchLimit) {
        await db.command({ compact: policy.collection }).catch(() => {});
        res.compacted = true;
      }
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
