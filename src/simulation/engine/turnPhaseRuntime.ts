import { logger } from "@/lib/observability/logger";
import { AsyncLocalStorage } from "async_hooks";
import * as Sentry from "@sentry/nextjs";
import type {
  TurnPhaseExecutionStatus,
  TurnPhaseSkipReason,
  TurnPhaseTelemetry,
  TurnPhaseTelemetryMap,
} from "@/lib/db/types";
import type { Db } from "mongodb";
import { createTurnPhaseTelemetry } from "@/simulation/engine/phaseTelemetry";
import {
  beginPhaseProfiling,
  endPhaseProfiling,
  phaseRoundTrips,
  phaseTopCollectionsByRoundTrips,
  phaseWriteStats,
  roundTripCountsAvailable,
} from "@/lib/observability/mongoRoundTrips";
import { roundTripBudgetFor } from "./turnPhaseBudgets";
import {
  discardPhaseSubsteps,
  peekPhaseSubsteps,
  takePhaseSubsteps,
} from "@/lib/observability/phaseSubsteps";
import { withSpan } from "@/lib/observability/spans";
import type { CompletedTurnPhaseObservation, TurnPhaseRuntime } from "@/simulation/engine/types";
import { TURN_LOCK_HEARTBEAT_MS, phaseTimeoutMs } from "@/lib/turn/processingLock";
import { recordAudit } from "@/lib/audit/recordAudit";
import { runInAuditContext, turnPhaseTraceId } from "@/lib/observability/context";
import type { ActionAuditInput } from "@/lib/db/types/actionAuditLog";
import {
  encodeResumeResult,
  INTERRUPTED_PHASE_NOT_RERUN_MESSAGE,
  phaseRequiresResumeResult,
  phaseBlocksResumeWhenInterrupted,
  TurnResumeRefusedError,
  TurnPhaseCompletionPersistError,
  TurnResumeResultUnavailableError,
  type CrashedTurnPhaseState,
  type ResumeResultOutcome,
} from "./turnPhaseResumeResults";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import {
  TurnShutdownDrainError,
  getTurnShutdownDrainSignal,
  isTurnShutdownDrainRequested,
} from "@/lib/turn/turnShutdownDrain";
import {
  TurnLockLostError,
  isTurnLockLost,
  markTurnLockLost,
  turnLockFenceActive,
  turnLockFenceFilter,
} from "@/lib/turn/turnLockHolder";
import { describeTurnError, maybeInjectTurnFault } from "@/lib/turn/faultInjection";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/**
 * Phases that only READ state to produce a derivative/historical record
 * (snapshots, scans, telemetry) rather than mutate live game entities. Kept
 * out of the coarse per-phase audit envelope below - auditing the audit/
 * telemetry machinery itself would be noise, not forensic signal (forensics
 * plan §3.1/§4 T2.7). Curated by name against `BASE_TURN_PHASE_NAMES`
 * (`src/simulation/phases/turnPhaseNames.ts`, not modified here) - every
 * `*Snapshot` phase plus the existing scan/detection/logging/reconcile
 * phases. Everything else that reaches `runPhase` is treated as mutating.
 */
/** Phases below this many round trips do not record their top collections. */
export const TOP_COLLECTIONS_MIN_ROUND_TRIPS = 100;

/** Phases below this many written documents do not record their top write targets. */
export const TOP_WRITE_COLLECTIONS_MIN_DOCUMENTS = 100;

const READ_ONLY_PHASES = new Set<string>([
  "financialSuspectScan",
  "activityLogging",
  "auditAnomalyScan",
  "suspiciousDetection",
  "gameHealthSnapshot",
  "ledgerPreForexSnapshot",
  "ledgerBalanceSnapshot",
  "ledgerReconcile",
  "metricHistory",
  "interestRateSnapshot",
  "partyHistorySnapshot",
  "researchTelemetry",
  "portfolioSnapshot",
  "corpPortfolioSnapshot",
  "stockExchangeSnapshot",
  "investorRankingSnapshot",
  "wealthListSnapshot",
]);

/** Best-effort, cheap-only summary counts for the coarse phase envelope -
 * never inspects per-entity data, just whatever shape `fn()` already
 * returned (a count, an array length, or a `{count|length|processed}`
 * field on a result object). */
function cheapPhaseResultMeta(result: unknown): Record<string, unknown> | undefined {
  if (result == null) return undefined;
  if (Array.isArray(result)) return { count: result.length };
  if (typeof result === "number") return { count: result };
  if (typeof result === "object") {
    const r = result as Record<string, unknown>;
    if (typeof r.count === "number") return { count: r.count };
    if (typeof r.length === "number") return { count: r.length };
    if (typeof r.processed === "number") return { count: r.processed };
  }
  return undefined;
}

// The live overlay shares the processing lock fields with crash recovery.
// Unfenced, non-checkpoint completions can be throttled; starts and recovery
// checkpoints must land before the turn continues.
const PHASE_STATUS_FLUSH_THROTTLE_MS = 1500;

type PhaseWork<T extends unknown[]> = {
  [K in keyof T]: readonly [name: string, run: () => Promise<T[K]>];
};
type PhaseResults<T extends unknown[]> = { [K in keyof T]: T[K] | null };
type PhaseWaveRunner = <T extends unknown[]>(
  phases: PhaseWork<T>,
  batchCompletions: boolean
) => Promise<PhaseResults<T>>;
const phaseWaveRunners = new WeakMap<TurnPhaseRuntime, PhaseWaveRunner>();

interface PhaseWaveMember {
  start(fields?: Record<string, unknown>): Promise<void>;
  complete?: (fields: Record<string, unknown>, publish: () => void) => void;
}

/** Run independent phases with a durable checkpoint for each member. */
export function runParallelPhases<T extends unknown[]>(
  runtime: TurnPhaseRuntime,
  ...phases: PhaseWork<T>
): Promise<PhaseResults<T>> {
  return (
    phaseWaveRunners.get(runtime)?.<T>(phases, false) ??
    collectPhaseResults<T>(
      phases.map(([name, run]) => runtime.runPhase(name, run, { checkpoint: true }))
    )
  );
}

/** Batch completions for phases with no balance transfers or downstream resume results. */
export function runNonFinancialPhaseWave<T extends unknown[]>(
  runtime: TurnPhaseRuntime,
  ...phases: PhaseWork<T>
): Promise<PhaseResults<T>> {
  return (
    phaseWaveRunners.get(runtime)?.<T>(phases, true) ?? runParallelPhases<T>(runtime, ...phases)
  );
}

async function collectPhaseResults<T extends unknown[]>(
  runs: Promise<unknown>[]
): Promise<PhaseResults<T>> {
  try {
    return (await Promise.all(runs)) as PhaseResults<T>;
  } catch (error) {
    // The turn cannot release the lock while a sibling is finishing its work.
    const settled = await Promise.allSettled(runs);
    const lockLoss = settled.find(
      (result) => result.status === "rejected" && result.reason instanceof TurnLockLostError
    );
    throw lockLoss?.status === "rejected" ? lockLoss.reason : error;
  }
}

export function createTurnPhaseRuntime(input: {
  db: Pick<Db, "collection">;
  phaseStatuses: TurnPhaseTelemetryMap;
  warnings: string[];
  currentPhaseRef: { current: string | null };
  /**
   * Phase names a crashed previous holder already applied, for a resumed turn. Empty
   * or absent on every normal turn. See the resume gate in `runPhase`.
   */
  alreadyApplied?: Set<string>;
  /**
   * How the dead holder left each applied phase, plus stored results of
   * completed phases a later phase consumes. Absent on a normal turn.
   */
  resumed?: CrashedTurnPhaseState;
  /**
   * Combined phase eligibility predicate for simulation profiles, singleplayer
   * exclusions and shared-world scan cadence. A false result skips the phase
   * without executing its function. The boolean does not identify which
   * eligibility condition rejected the phase.
   */
  shouldRunPhase?: (phaseName: string) => boolean;
  /** Recovery-only boundary: defer work whose prerequisites have not settled. */
  blockedByFailure?: (phaseName: string) => boolean;
  /**
   * Turn number for the `"turn:<n>:<phase>"` audit traceId. Optional so tests
   * that don't exercise the audit spine can omit it; defaults to 0.
   */
  turn?: number;
  /** Sandbox tooling hook. Omitted by production turn execution. */
  onPhaseCompleted?: (phase: CompletedTurnPhaseObservation) => Promise<void>;
  /**
   * Where phase status lives. `processingLock` (the default) mirrors every
   * transition onto `gameState` under the processing lock and renews the lock's
   * heartbeat. `memory` keeps statuses in `phaseStatuses` only and never touches
   * `gameState`: it is for the reporting phases that run after the lock is
   * released, where there is no lock to renew and none to guard the writes.
   */
  statusPersistence?: "processingLock" | "memory";
}): TurnPhaseRuntime {
  const {
    db,
    phaseStatuses,
    warnings,
    currentPhaseRef,
    shouldRunPhase,
    alreadyApplied,
    resumed,
    onPhaseCompleted,
  } = input;
  const lockless = input.statusPersistence === "memory";
  const resumeOutcomes = new Map<string, ResumeResultOutcome>();
  const turn = input.turn ?? 0;
  let lastFlushAtMs = 0;
  let nextInvocationId = 0;
  let stopError: Error | null = null;
  const lockLostListeners = new Set<(error: TurnLockLostError) => void>();

  function loseLock(detail: string): TurnLockLostError {
    const error = new TurnLockLostError(detail);
    markTurnLockLost();
    for (const listener of lockLostListeners) listener(error);
    return error;
  }

  function assertLockHeld(detail: string): void {
    if (!lockless && isTurnLockLost()) throw loseLock(detail);
  }
  // Nested work may bypass its own ancestors, but never a different runtime's
  // drain. Keep this context beside the invocation ids it identifies.
  const phaseInvocationChain = new AsyncLocalStorage<readonly number[]>();
  // A timeout cannot cancel the phase function, which keeps issuing
  // writes. Every timed-out phase stays here until its function settles, and no
  // new phase starts (nor does the turn complete or release its lock) until the
  // set is empty. A function that never settles therefore halts the turn with
  // its lock held: safety over liveness.
  const drainingPhases = new Map<number, Promise<void>>();

  async function waitForDrainingPhases(): Promise<void> {
    const ancestors = phaseInvocationChain.getStore() ?? [];
    for (;;) {
      const pending = [...drainingPhases.entries()]
        .filter(([id]) => !ancestors.includes(id))
        .map(([, drained]) => drained);
      if (pending.length === 0) return;
      await Promise.all(pending);
    }
  }

  async function setPhaseStatus(
    phase: string,
    status: TurnPhaseExecutionStatus,
    options: {
      reason?: TurnPhaseSkipReason;
      message?: string;
      touchHeartbeat?: boolean;
      roundTrips?: number;
      roundTripBudget?: number;
      topCollections?: TurnPhaseTelemetry["topCollections"];
      substeps?: TurnPhaseTelemetry["substeps"];
      resumeCarried?: TurnPhaseTelemetry["resumeCarried"];
      checkpoint?: boolean;
      /** Written in the same gameState update as the status, then flushed at once. */
      result?: Record<string, unknown>;
      wave?: PhaseWaveMember;
    } = {}
  ): Promise<void> {
    assertLockHeld(`before marking phase "${phase}" ${status}`);
    const now = new Date();
    const current = phaseStatuses[phase] ?? createTurnPhaseTelemetry(now, "pending");
    const next: TurnPhaseTelemetry = {
      ...current,
      ...(options.roundTrips != null && options.roundTripBudget != null
        ? {
            roundTrips: options.roundTrips,
            roundTripBudget: options.roundTripBudget,
            overBudget: options.roundTrips > options.roundTripBudget,
          }
        : {}),
      ...(options.topCollections?.length ? { topCollections: options.topCollections } : {}),
      ...(options.substeps ? { substeps: options.substeps } : {}),
      ...((status === "skipped" || status === "failed") && options.resumeCarried
        ? { resumeCarried: options.resumeCarried }
        : {}),
      status,
      updatedAt: now,
      startedAt:
        status === "running" || status === "completed"
          ? (current.startedAt ?? now)
          : current.startedAt,
      completedAt:
        status === "completed" ||
        status === "skipped" ||
        status === "failed" ||
        status === "notReached"
          ? now
          : null,
      reason:
        status === "completed" || status === "running" ? null : (options.reason ?? current.reason),
      message:
        status === "completed" || status === "running"
          ? null
          : (options.message ?? current.message),
    };
    // Publish a required completion checkpoint only after its durable write.
    // If a later phase consumes the result, the marker and result land together.
    const stagedCompletion =
      status === "completed" && (phaseRequiresResumeResult(phase) || options.checkpoint);
    if (!stagedCompletion || lockless) phaseStatuses[phase] = next;
    if (lockless) {
      if (status === "running") currentPhaseRef.current = phase;
      return;
    }

    // Every start must land before the callback can mutate. A coalesced start
    // leaves a pending phase eligible for duplicate execution after a crash.
    // Completion telemetry remains coalesced; recovery conservatively treats a
    // durable running marker as interrupted when completion was not flushed.
    const isAbnormal = status === "failed" || status === "skipped" || status === "notReached";
    const windowElapsed = now.getTime() - lastFlushAtMs >= PHASE_STATUS_FLUSH_THROTTLE_MS;

    // Keep the in-memory current-phase pointer live regardless of flush timing.
    if (status === "running") currentPhaseRef.current = phase;

    // Result-carrying completions must land atomically with their saved output.
    // With the lock fence on (turn resilience stage 1) every completion lands at
    // once: a coalesced completion that never flushes leaves a finished step
    // looking interrupted after a process death, and recovery cannot tell it
    // from one that was in flight.
    if (
      status !== "running" &&
      !isAbnormal &&
      !windowElapsed &&
      !stagedCompletion &&
      !turnLockFenceActive()
    )
      return;
    lastFlushAtMs = now.getTime();

    const setFields: Record<string, unknown> = {
      [`processingPhaseStatuses.${phase}`]: next,
    };
    if (options.touchHeartbeat !== false) {
      setFields.processingHeartbeatAt = now;
    }
    if (status === "running") {
      setFields.processingPhase = phase;
    }
    if (options.result) {
      setFields[`processingPhaseResults.${phase}`] = options.result;
    }

    if (options.wave && (status === "running" || status === "skipped")) {
      await options.wave.start(setFields);
      return;
    }
    if (stagedCompletion && !options.result && options.wave?.complete) {
      options.wave.complete(setFields, () => {
        phaseStatuses[phase] = next;
      });
      return;
    }

    const persisted = await persistStatusFields(setFields);
    if (persisted.matchedCount === 0) {
      if (turnLockFenceActive()) throw loseLock(`could not mark phase "${phase}" ${status}`);
      if (status === "running" || stagedCompletion) {
        const action = status === "running" ? "start" : "checkpoint";
        throw new Error(`Cannot ${action} phase "${phase}": processing lock no longer matches`);
      }
    }
    if (stagedCompletion) phaseStatuses[phase] = next;
  }

  function persistStatusFields(fields: Record<string, unknown>) {
    return gameStateCollection(db).updateOne(
      { _id: "current", isProcessing: true, ...turnLockFenceFilter() },
      { $set: fields }
    );
  }

  async function persistWave(fields: Record<string, unknown>): Promise<void> {
    if (Object.keys(fields).length === 0) return;
    assertLockHeld("before persisting phase wave");
    const result = await persistStatusFields({ ...fields, processingHeartbeatAt: new Date() });
    if (result.matchedCount === 0) throw loseLock("could not persist phase wave");
    assertLockHeld("after persisting phase wave");
  }

  async function runPhaseWave<T extends unknown[]>(
    phases: PhaseWork<T>,
    batchCompletions: boolean
  ): Promise<PhaseResults<T>> {
    if (!lockless && isTurnShutdownDrainRequested()) {
      stopError = new TurnShutdownDrainError(
        getTurnShutdownDrainSignal() ?? "SIGTERM",
        phases[0]?.[0]
      );
      throw stopError;
    }
    if (lockless || !turnLockFenceActive() || phases.length < 2)
      return collectPhaseResults<T>(
        phases.map(([name, fn]) => runPhase(name, fn, { checkpoint: true }))
      );

    const starts = Promise.withResolvers<void>();
    const startFields: Record<string, unknown> = {};
    let outstandingStarts = phases.length;
    const completionFields: Record<string, unknown> = {};
    const publishCompletions: Array<() => void> = [];
    const runs = phases.map(([name, fn]) => {
      let submitted = false;
      const member: PhaseWaveMember = {
        start(fields) {
          if (!submitted) {
            submitted = true;
            Object.assign(startFields, fields);
            if (--outstandingStarts === 0)
              void persistWave(startFields).then(starts.resolve, starts.reject);
          }
          return starts.promise;
        },
      };
      if (
        batchCompletions &&
        !phaseRequiresResumeResult(name) &&
        !phaseBlocksResumeWhenInterrupted(name)
      ) {
        member.complete = (fields, publish) => {
          Object.assign(completionFields, fields);
          publishCompletions.push(publish);
        };
      }
      return runPhase(name, fn, { checkpoint: true, wave: member }).finally(() => {
        // A resume refusal or a lock loss can exit before submitting a start.
        void member.start().catch(() => undefined);
      });
    });

    try {
      return await collectPhaseResults<T>(runs);
    } finally {
      try {
        await persistWave(completionFields);
        for (const publish of publishCompletions) publish();
      } catch (error) {
        stopError =
          error instanceof TurnLockLostError
            ? error
            : new TurnResumeRefusedError("Could not persist phase wave completions.");
        throw stopError;
      }
    }
  }

  async function markPhaseSkipped(
    phase: string,
    reason: TurnPhaseSkipReason,
    message: string
  ): Promise<void> {
    await setPhaseStatus(phase, "skipped", { reason, message });
  }

  async function runPhase<T>(
    name: string,
    fn: () => Promise<T>,
    { checkpoint = false, wave }: { checkpoint?: boolean; wave?: PhaseWaveMember } = {}
  ): Promise<T | null> {
    const timeoutMs = phaseTimeoutMs(name);
    if (isTurnLockLost()) throw new TurnLockLostError(`before phase "${name}"`);
    if (stopError) throw stopError;
    // A combined predicate can reject an ordinary cadence or singleplayer
    // phase as well as a simulation profile. Record the known conditional
    // skip without claiming a profile that the predicate does not expose.
    // Do not execute the function or arm its timeout/heartbeat timers.
    if (shouldRunPhase && !shouldRunPhase(name)) {
      await setPhaseStatus(name, "skipped", {
        reason: "conditional",
        message: "skipped: phase eligibility predicate",
        wave,
      });
      return null;
    }
    // RESUME GATE. Re-entry into an unfinished turn: `alreadyApplied` names
    // phases that must not run again (completed, plus the interrupted one) because
    // running them would double-apply writes that already landed.
    //
    // A skipped phase returns nothing, so a phase whose result a later phase reads
    // hands back the bounded copy stored with its completed status. An interrupted
    // phase, or a completed one without a valid copy, returns null and records why;
    // `requirePhaseResult` turns that into an explicit failure.
    if (
      name !== "fiscalYear" &&
      name !== "playerIncomeTax" &&
      name !== "incomeTaxBases" &&
      name !== "legislativeSupply" &&
      (alreadyApplied?.has(name) || resumed?.completed.has(name) || resumed?.interrupted.has(name))
    ) {
      const resumeCarried = resumed?.completed.has(name) ? "completed" : "interrupted";
      const restored =
        resumeCarried === "completed" && phaseRequiresResumeResult(name)
          ? ((resumed?.results[name] as T | undefined) ?? null)
          : null;
      if (phaseRequiresResumeResult(name)) {
        resumeOutcomes.set(
          name,
          restored !== null ? "restored" : resumeCarried === "completed" ? "missing" : "interrupted"
        );
      }
      if (phaseBlocksResumeWhenInterrupted(name) && restored === null) {
        stopError = new TurnResumeResultUnavailableError(
          name,
          resumeCarried === "completed" ? "missing" : "interrupted",
          "turn processing"
        );
        throw stopError;
      }
      // Carry the restored copy forward, so a second crash can restore it again.
      const result = restored !== null ? encodeResumeResult(name, restored) : null;
      if (resumeCarried === "interrupted") {
        // Never record an unfinished phase as applied: it failed, and says so.
        warnings.push(`${name}: ${INTERRUPTED_PHASE_NOT_RERUN_MESSAGE}`);
        await setPhaseStatus(name, "failed", {
          reason: "other",
          message: INTERRUPTED_PHASE_NOT_RERUN_MESSAGE,
          resumeCarried,
        });
        return restored;
      }
      await setPhaseStatus(name, "skipped", {
        reason: "upstreamAbort",
        message:
          restored !== null
            ? "skipped: already applied before crash; restored its completed result"
            : "skipped: already applied before crash",
        resumeCarried,
        wave,
        ...(result ? { result } : {}),
      });
      return restored;
    }
    if (input.blockedByFailure?.(name)) {
      await setPhaseStatus(name, "notReached", {
        reason: "upstreamAbort",
        message: "Deferred until the failed market and its prerequisites complete.",
      });
      return null;
    }
    await waitForDrainingPhases();
    assertLockHeld(`before phase "${name}"`);
    if (stopError) throw stopError;
    if (!lockless && isTurnShutdownDrainRequested()) {
      stopError = new TurnShutdownDrainError(getTurnShutdownDrainSignal() ?? "SIGTERM", name);
      throw stopError;
    }
    const invocationId = ++nextInvocationId;
    const invocationChain = [...(phaseInvocationChain.getStore() ?? []), invocationId];
    // Set by the timeout once it fires; settles when the timed-out function does.
    let drained: Promise<void> | null = null;
    const lateCompletion: { value?: { result: T } } = {};
    const lateFailure: { value?: unknown } = {};
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        // Registered synchronously, before the rejection reaches any awaiting
        // caller, so no other lane can start a phase in between.
        drained = beginDrain();
        reject(new Error(`Phase "${name}" timed out after ${timeoutMs / 1000}s`));
      }, timeoutMs);
    });
    // A heartbeat that matches nothing means another process took the lock (or
    // marked it abandoned). Stop the turn now; its phase function cannot be
    // cancelled, but no further phase, status or completion write follows.
    let rejectLockLost: (e: Error) => void = () => {};
    const lockLostPromise = new Promise<never>((_, reject) => {
      rejectLockLost = reject;
    });
    lockLostListeners.add(rejectLockLost);
    lockLostPromise.catch(() => {});
    const onHeartbeatResult = (res: { matchedCount: number }) => {
      if (turnLockFenceActive() && res.matchedCount === 0) {
        loseLock(`heartbeat during phase "${name}"`);
      }
    };
    let heartbeatTimer = setInterval(() => {
      // Heartbeats renew the lock only. An in-flight heartbeat may finish after
      // a terminal status write and must never revive that phase as running.
      // Substeps are written as nested fields rather than replacing the status,
      // so the progress overlay gains live detail without creating that race.
      if (lockless) return;
      const now = new Date();
      const substeps = peekPhaseSubsteps(name);
      const setFields: Record<string, unknown> = { processingHeartbeatAt: now };
      if (substeps) {
        setFields[`processingPhaseStatuses.${name}.substeps`] = substeps;
        setFields[`processingPhaseStatuses.${name}.updatedAt`] = now;
      }
      void gameStateCollection(db)
        .updateOne(
          { _id: "current", isProcessing: true, ...turnLockFenceFilter() },
          { $set: setFields }
        )
        .then(onHeartbeatResult)
        .catch((err) => {
          logger.warn("Turn", `Failed to refresh heartbeat for phase "${name}"`, {
            error: err,
            phase: name,
          });
          Sentry.captureException(err, {
            extra: { phase: name, component: "turnHeartbeat" },
          });
        });
    }, TURN_LOCK_HEARTBEAT_MS);

    const phaseStart = Date.now();
    // Audit correlation id shared by this phase's coarse envelope AND any
    // fine-grained `recordAudit`/`recordAuditBulk` calls nested inside `fn()`
    // (corporationTurn, electionResolution, bondTurn, …) - see
    // `runInAuditContext` below (forensics plan §3.1, T2.7).
    const traceId = turnPhaseTraceId(turn, name);
    const isMutatingPhase = !READ_ONLY_PHASES.has(name);

    // The timeout is reported by the catch below as usual; this only holds the
    // phase open until its function settles. Renew the lock while draining;
    // neither heartbeat writes phase status or revives the failed marker.
    function beginDrain(): Promise<void> {
      clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (lockless) return;
        const now = new Date();
        const substeps = peekPhaseSubsteps(name);
        const setFields: Record<string, unknown> = { processingHeartbeatAt: now };
        if (substeps) {
          setFields[`processingPhaseStatuses.${name}.substeps`] = substeps;
          setFields[`processingPhaseStatuses.${name}.updatedAt`] = now;
        }
        void gameStateCollection(db)
          .updateOne(
            { _id: "current", isProcessing: true, ...turnLockFenceFilter() },
            { $set: setFields }
          )
          .then(onHeartbeatResult)
          .catch((err) => {
            logger.warn("Turn", `Failed to refresh heartbeat for draining phase "${name}"`, {
              error: err,
              phase: name,
            });
            Sentry.captureException(err, {
              extra: { phase: name, component: "turnHeartbeat" },
            });
          });
      }, TURN_LOCK_HEARTBEAT_MS);
      const settled = work
        .then(
          (result) => {
            lateCompletion.value = { result };
            logger.warn("Turn", `Timed-out phase "${name}" finished after its timeout`, {
              phase: name,
            });
          },
          (lateErr) => {
            lateFailure.value = lateErr;
            if (phaseBlocksResumeWhenInterrupted(name)) {
              stopError =
                lateErr instanceof TurnMustStopError
                  ? lateErr
                  : new TurnResumeRefusedError(
                      `${name} failed after timeout; the turn stops for repair.`
                    );
            }
            logger.error("Turn", `Timed-out phase "${name}" failed after its timeout`, lateErr, {
              phase: name,
            });
            Sentry.captureException(lateErr, {
              extra: { phase: name, settledAfterTimeout: true },
            });
          }
        )
        .finally(() => {
          drainingPhases.delete(invocationId);
        });
      drainingPhases.set(invocationId, settled);
      return settled;
    }

    const work = phaseInvocationChain.run(invocationChain, () =>
      runInAuditContext(
        traceId,
        async () => {
          await setPhaseStatus(name, "running", { wave });
          if (stopError) throw stopError;
          assertLockHeld(`before executing phase "${name}"`);
          beginPhaseProfiling(name);
          maybeInjectTurnFault(name, null);
          Sentry.addBreadcrumb({
            category: "turn.phase",
            message: `Phase "${name}" started`,
            level: "info",
            data: { phase: name },
          });
          // Each phase becomes a span nested under the turn cron transaction,
          // so the error tracker's trace view shows a per-phase timing waterfall and
          // flags which phase failed (span status ERROR) - not just the
          // pre-existing breadcrumbs.
          return await withSpan(
            `turn.phase.${name}`,
            { op: "turn.phase", tags: { "turn.phase": name } },
            () => fn()
          );
        },
        { kind: "system" }
      )
    );

    async function completePhase(result: T): Promise<T> {
      assertLockHeld(`after executing phase "${name}"`);
      const phaseDurationMs = Date.now() - phaseStart;
      if (onPhaseCompleted) await onPhaseCompleted({ name, result });
      assertLockHeld(`before completing phase "${name}"`);
      Sentry.addBreadcrumb({
        category: "turn.phase",
        message: `Phase "${name}" completed`,
        level: "info",
        data: { phase: name, durationMs: phaseDurationMs },
      });
      // A slow phase is a perf signal, not an error: it is recorded as the
      // breadcrumb above (with durationMs) and tracked first-class by the
      // turndiag tooling off the turn logs. We deliberately do NOT mint a
      // standalone error issue, which only duplicated that signal as
      // error-tracker noise.
      // Coarse per-phase audit envelope (forensics plan §3.1/§4 T2.7) - one
      // `recordAudit` call, fire-and-forget, never awaited; skipped for
      // read-only/telemetry phases. `recordAudit` itself is a no-op when
      // `gameConfig.auditLog` is off, so this is zero-cost by default.
      if (isMutatingPhase) {
        const entry: ActionAuditInput = {
          source: "turn",
          category: "system",
          action: "turn.phase",
          phase: name,
          turn,
          traceId,
          actor: { kind: "system" },
          subject: { type: "turnPhase", id: name, name },
          outcome: "ok",
          meta: { durationMs: phaseDurationMs, ...cheapPhaseResultMeta(result) },
        };
        recordAudit(entry);
      }
      // Round-trip budget (see turnPhaseBudgets.ts). Warn-only: a phase over
      // budget is a perf regression to fix, not a failed turn.
      const roundTrips = roundTripCountsAvailable() ? phaseRoundTrips(name) : undefined;
      const roundTripBudget = roundTripBudgetFor(name);
      if (roundTrips != null && roundTrips > roundTripBudget) {
        const topCollections = phaseTopCollectionsByRoundTrips(name)
          .map(({ collection, roundTrips: count }) => `${collection}:${count}`)
          .join(", ");
        logger.warn(
          "Turn",
          `Phase "${name}" issued ${roundTrips} Mongo round trips, over its budget of ${roundTripBudget}. ` +
            `Top collections: ${topCollections}. See src/simulation/engine/turnPhaseBudgets.ts.`,
          { phase: name, roundTrips, roundTripBudget, topCollections }
        );
        Sentry.addBreadcrumb({
          category: "turn.phase",
          message: `Phase "${name}" over round-trip budget`,
          level: "warning",
          data: { phase: name, roundTrips, roundTripBudget },
        });
      }
      const substeps = takePhaseSubsteps(name);
      const topCollections =
        roundTrips != null && roundTrips >= TOP_COLLECTIONS_MIN_ROUND_TRIPS
          ? phaseTopCollectionsByRoundTrips(name, 3)
          : undefined;
      // Write volume. Round trips say how many commands crossed the wire;
      // documentsWritten says how many documents and index entries Mongo had to
      // write, which is what the disk actually pays for. Available whenever
      // command monitoring is on. The turn worker can run without it.
      const writeStats = roundTripCountsAvailable() ? phaseWriteStats(name) : undefined;
      const writeTelemetry =
        writeStats && writeStats.commands > 0
          ? {
              writeCommands: writeStats.commands,
              documentsWritten: writeStats.documents,
              ...(writeStats.bytes > 0 ? { writeBytes: writeStats.bytes } : {}),
              ...(writeStats.documents >= TOP_WRITE_COLLECTIONS_MIN_DOCUMENTS
                ? { topWriteCollections: writeStats.topCollections }
                : {}),
            }
          : {};
      const completionTelemetry = {
        ...(roundTrips == null ? {} : { roundTrips, roundTripBudget }),
        ...(topCollections ? { topCollections } : {}),
        ...(substeps ? { substeps } : {}),
        ...writeTelemetry,
      };
      if (phaseRequiresResumeResult(name)) {
        // A dependent phase consumes this result, so the completed marker and
        // its stored copy land together before the turn moves on, or the turn
        // stops. Two awaited writes per turn (running, completed) for this one
        // phase; every other phase keeps the coalesced flush.
        const stored = encodeResumeResult(name, result);
        try {
          if (!stored) throw new Error("result is not a storable completion result");
          await setPhaseStatus(name, "completed", { ...completionTelemetry, result: stored });
        } catch (persistErr) {
          if (persistErr instanceof TurnLockLostError) throw persistErr;
          throw new TurnPhaseCompletionPersistError(name, persistErr);
        }
        return result;
      }
      const completedWrite = setPhaseStatus(name, "completed", {
        ...completionTelemetry,
        checkpoint,
        wave,
      }).catch((err) => {
        if (err instanceof TurnLockLostError) {
          if (checkpoint || turnLockFenceActive()) throw err;
          return;
        }
        if (checkpoint)
          throw new TurnResumeRefusedError(`Could not persist the completion of ${name}.`);
        logger.warn("Turn", `Failed to mark phase "${name}" completed`, {
          error: err,
          phase: name,
        });
      });
      if (checkpoint || turnLockFenceActive()) await completedWrite;
      return result;
    }

    try {
      return await completePhase(await Promise.race([work, timeoutPromise, lockLostPromise]));
    } catch (err) {
      if (err instanceof TurnLockLostError || err instanceof TurnShutdownDrainError) {
        discardPhaseSubsteps(name);
        stopError = err;
        throw err;
      }
      if (err instanceof TurnPhaseCompletionPersistError || err instanceof TurnResumeRefusedError) {
        // Writes landed, so this is not a phase failure to log and continue past.
        // The in-memory status stays "running"; the turn aborts and a resume
        // treats the phase as interrupted.
        discardPhaseSubsteps(name);
        warnings.push(`${name}: ${err.message}`);
        stopError = err;
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      if (!drained && phaseBlocksResumeWhenInterrupted(name)) {
        stopError =
          err instanceof TurnMustStopError
            ? err
            : new TurnResumeRefusedError(`${name} failed; the turn stops for repair.`);
      }
      logger.error("Turn", `Phase "${name}" failed: ${message}`, err, { phase: name });
      Sentry.captureException(err, { extra: { phase: name } });
      if (isMutatingPhase) {
        recordAudit({
          source: "turn",
          category: "system",
          action: "turn.phase",
          phase: name,
          turn,
          traceId,
          actor: { kind: "system" },
          subject: { type: "turnPhase", id: name, name },
          outcome: "error",
          reason: message,
        });
      }
      const storedMessage = describeTurnError(err);
      const persistFailure = (substeps: TurnPhaseTelemetry["substeps"] | undefined) =>
        setPhaseStatus(name, "failed", {
          reason: err instanceof TurnMustStopError ? "mustStop" : "other",
          message: storedMessage,
          ...(substeps ? { substeps } : {}),
        }).catch((setErr) => {
          if (setErr instanceof TurnLockLostError) return;
          logger.warn("Turn", `Failed to mark phase "${name}" failed`, {
            error: setErr,
            phase: name,
          });
        });
      const initialFailureWrite = persistFailure(
        drained ? peekPhaseSubsteps(name) : takePhaseSubsteps(name)
      );
      warnings.push(`${name}: ${message}`);
      if (drained) {
        await drained;
        // The prompt timeout marker and final drained snapshot both replace
        // the phase status. Serialize them so a slow first write cannot land
        // last and overwrite substeps recorded while the callback drained.
        await initialFailureWrite;
        assertLockHeld(`after draining phase "${name}"`);
        if (lateFailure.value instanceof TurnMustStopError) {
          await setPhaseStatus(name, "failed", {
            reason: "mustStop",
            message: lateFailure.value.message,
            substeps: takePhaseSubsteps(name),
          });
          throw lateFailure.value;
        }
        if (lateCompletion.value && phaseRequiresResumeResult(name)) {
          // A timeout cannot cancel writes. Once this exact invocation returns
          // successfully, retain its real flows rather than stranding treasury
          // settlement or replaying the bond phase. Persist completion and its
          // validated result atomically, after the prompt failure marker.
          // Rejection, missing output and an unavailable primary still fail
          // closed; elapsed time alone never establishes committed flows.
          try {
            return await completePhase(lateCompletion.value.result);
          } catch (completionErr) {
            if (completionErr instanceof TurnPhaseCompletionPersistError) {
              warnings.push(`${name}: ${completionErr.message}`);
              stopError = completionErr;
            }
            throw completionErr;
          }
        }
        const finalSubsteps = takePhaseSubsteps(name);
        if (finalSubsteps) await persistFailure(finalSubsteps);
      } else if (checkpoint) {
        await initialFailureWrite;
        assertLockHeld(`after failing phase "${name}"`);
      } else {
        void initialFailureWrite;
      }
      if (err instanceof TurnMustStopError) {
        await initialFailureWrite;
        throw err;
      }
      if (phaseBlocksResumeWhenInterrupted(name)) {
        await initialFailureWrite;
        stopError ??= new TurnResumeRefusedError(
          `${name} did not complete successfully; the turn stops with its evidence preserved for repair.`
        );
        throw stopError;
      }
      return null;
    } finally {
      lockLostListeners.delete(rejectLockLost);
      endPhaseProfiling(name);
      clearInterval(heartbeatTimer);
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  function requirePhaseResult<T>(phase: string, result: T | null, dependent: string): T {
    if (result !== null) return result;
    const outcome = resumeOutcomes.get(phase);
    if (outcome === "missing" || outcome === "interrupted") {
      throw new TurnResumeResultUnavailableError(phase, outcome, dependent);
    }
    throw new Error(`${dependent} requires a completed ${phase} result`);
  }

  const runtime: TurnPhaseRuntime = {
    runPhase,
    markPhaseSkipped,
    drainTimedOutPhases: waitForDrainingPhases,
    requirePhaseResult,
    isPhaseEligible: (phase: string) => !shouldRunPhase || shouldRunPhase(phase),
    resumeResultOutcome: (phase: string) => resumeOutcomes.get(phase) ?? null,
  };
  phaseWaveRunners.set(runtime, runPhaseWave);
  return runtime;
}
