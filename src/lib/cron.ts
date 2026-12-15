import * as cron from "node-cron";
import { logger } from "@/lib/observability/logger";
import { alertOps } from "@/lib/observability/alertOps";
import { dispatchNativePush } from "@/lib/nativePush/dispatcher";
import * as Sentry from "@sentry/nextjs";
import { trackCheckpoint } from "@/lib/turn/subhour/checkpointTelemetry";
import { runMarketTick } from "@/lib/turn/subhour/marketTick";
import { runHalfHourTick } from "@/lib/turn/subhour/halfHourTick";
import { runNppSubhourTick } from "@/lib/turn/subhour/nppSubhourTick";
import { updateCampaignFogOfWar } from "@/lib/campaigns/fogOfWar";
import { processTurn, getGameState, initializeGameState } from "./turnSystem";
import { shouldFireBackupTurn } from "./cron/backupFireGuard";
import { checkBackupStatus } from "@/lib/ops/backupStatus";
import { backupTurnSchedule, resolveTurnCronMinute, turnCronSchedule } from "./cron/turnCronMinute";
import { getProcessingLockState, TURN_LOCK_STALE_MS } from "./turn/processingLock";
import { recordTurnHeapDelta } from "@/lib/observability/heapWatchdog";
import { getDb } from "@/lib/mongodb";
import { workerConfig } from "@/lib/config/worker";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { createTurnRetryController, type TurnRetryAttempt } from "@/lib/turn/turnRetry";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { resolveTurnResilienceStage } from "@/lib/turn/rules/staleLock";
import { tryFastStaleLockTakeover } from "@/lib/turn/turnLockHolder";
import { deploymentServiceSlug } from "@/lib/deploymentIdentity";
import { sweepPlayerRandomEventsRealtime } from "@/lib/events/pree/driver";
import { persistApiAbuseScan } from "@/lib/api/abuseDetection";
import { runDailyRetention } from "@/lib/retention/dailyRetention";
import { pruneMoneyJournals } from "@/lib/retention/moneyJournalPrune";
import { pruneProducerReceipts } from "@/lib/retention/producerReceiptPrune";
import { runAltScoring } from "@/lib/altDetection/run";
import { runAltDigest } from "@/lib/altDetection/digest";
import { runShareFillRecoveryPass } from "@/lib/corporations/commands/shareTrading/shareFillAudit";
import { captureServerProductEvent } from "@/lib/analytics/captureServer";
import {
  assertCronOwner,
  isCronWorkerProcess,
  shouldStartHostedBackgroundServices,
} from "@/lib/startupMode";
import { isTurnWorkerProcess } from "@/lib/turn/turnWorkerHandoff";
import { PatreonReconcileLockBusyError, runPatreonReconcile } from "@/lib/patreon/reconcile";
import { runtimeConfig } from "@/lib/config/runtime";
import { servicesConfig } from "@/lib/config/services";
import { serverEnv } from "@/lib/config/read";

/*
 * Sentry cron-monitor slug for the primary turn cron. Service-suffixed so
 * each Railway service (Sandbox Staging, Main Site) alerts on its own
 * monitor — `RAILWAY_ENVIRONMENT_NAME` alone is "production" on every
 * service in this project, which would collapse all deployments onto a
 * single shared monitor. When the Node process dies or instrumentation.ts
 * fails to re-init cron after a restart, Sentry stops receiving check-ins
 * and the monitor's missed-check-in alert fires — the only signal we have,
 * since an in-process detector dies with the process.
 *
 * Monitor config: hourly schedule covers both fast (every 30 min, sends
 * extras) and normal (every hour) modes. A missed check-in within
 * `checkinMargin` is tolerated; beyond that Sentry alerts.
 */
export function deriveTurnCronMonitorSlug(env: NodeJS.ProcessEnv = serverEnv()): string {
  return `turn-cron-${deploymentServiceSlug(env)}`;
}
const TURN_CRON_MONITOR_SLUG = deriveTurnCronMonitorSlug();
/** Minute of the hour (UTC) this world takes its turn; see cron/turnCronMinute.ts. */
const TURN_CRON_MINUTE = resolveTurnCronMinute();
const TURN_CRON_MONITOR_CONFIG = {
  schedule: { type: "crontab" as const, value: turnCronSchedule(TURN_CRON_MINUTE) },
  checkinMargin: 5,
  // Healthy turns take 5 to 8 minutes; 15 still flags a hung turn before the next.
  maxRuntime: 15,
  timezone: "UTC",
};

/**
 * Wraps a processTurn() call with before/after heap sampling. Logs the delta
 * to stdout (for Railway log timeline) and feeds the watchdog's ring buffer
 * so trip events include the recent per-turn growth pattern.
 */
async function runTurnWithHeapDiagnostics(
  source: "primary" | "backup" | "stuckLockSweep" | "staleLockWatchdog" | "retry",
  retryAttempt?: TurnRetryAttempt
): Promise<Awaited<ReturnType<typeof processTurn>>> {
  const before = process.memoryUsage();
  const t0 = Date.now();
  const result = await processTurn(retryAttempt ? { retryAttempt } : {});
  const after = process.memoryUsage();
  const durationMs = Date.now() - t0;
  const deltaBytes = after.heapUsed - before.heapUsed;
  recordTurnHeapDelta({
    turn: result.turn,
    beforeBytes: before.heapUsed,
    afterBytes: after.heapUsed,
    durationMs,
  });
  logger.info("Heap", "Turn heap usage", {
    turn: result.turn,
    source,
    beforeBytes: before.heapUsed,
    afterBytes: after.heapUsed,
    deltaBytes,
    rssBytes: after.rss,
    durationMs,
  });
  // A retry attempt reports to the controller that scheduled it.
  if (source !== "retry") void turnRetryController.onResult(result);
  return result;
}

type ScheduledTurnOutcome = "advanced" | "skipped" | "failed";

function logScheduledTurnResult(
  source: "primary" | "backup",
  result: Awaited<ReturnType<typeof processTurn>>
): ScheduledTurnOutcome {
  const data = { source, turn: result.turn, message: result.message };
  if (!result.success) {
    logger.error("Cron", "Turn outcome", undefined, { ...data, outcome: "failed" });
    return "failed";
  }
  if (result.turn === 0) {
    logger.info("Cron", "Turn outcome", { ...data, outcome: "skipped", reason: "lock" });
    return "skipped";
  }
  logger.info("Cron", "Turn outcome", { ...data, outcome: "advanced" });
  return "advanced";
}

function logCronJobError(
  job: string,
  message: string,
  error: unknown,
  data?: Record<string, unknown>
): void {
  Sentry.withScope((scope) => {
    scope.setTag("job", job);
    logger.error("cron", message, error, { job, ...data });
  });
}

const turnRetryController = createTurnRetryController({
  run: (attempt) => runTurnWithHeapDiagnostics("retry", attempt),
  record: async (entry) => {
    const db = await getDb();
    await gameStateCollection(db).updateOne({ _id: "current" }, { $set: { lastTurnRetry: entry } });
  },
});

let nativePushCron: ReturnType<typeof cron.schedule> | null = null;
let pushDispatchRunning = false;
let cronJob: ReturnType<typeof cron.schedule> | null = null;
let stockExchangeRefreshCron: ReturnType<typeof cron.schedule> | null = null;
let fogOfWarCron: ReturnType<typeof cron.schedule> | null = null;
let backupCron: ReturnType<typeof cron.schedule> | null = null;
let backupStatusCron: ReturnType<typeof cron.schedule> | null = null;
let stuckLockRecoveryCron: ReturnType<typeof cron.schedule> | null = null;
let staleLockWatchdogCron: ReturnType<typeof cron.schedule> | null = null;
let staleLockWatchdogRunning = false;

/**
 * Two full stale windows: twice what the :00/:30 turn crons require before the
 * 5-minute recovery sweep repossesses a lock.
 */
const STUCK_LOCK_SWEEP_MIN_AGE_MS = 2 * TURN_LOCK_STALE_MS;
let playerEventsSweepCron: ReturnType<typeof cron.schedule> | null = null;
let apiAbuseScanCron: ReturnType<typeof cron.schedule> | null = null;
let retentionCron: ReturnType<typeof cron.schedule> | null = null;
let moneyJournalPruneCron: ReturnType<typeof cron.schedule> | null = null;
let altScoringCron: ReturnType<typeof cron.schedule> | null = null;
let altDigestCron: ReturnType<typeof cron.schedule> | null = null;
let shareFillRecoveryCron: ReturnType<typeof cron.schedule> | null = null;
let patreonReconcileCron: ReturnType<typeof cron.schedule> | null = null;
let patreonReconcileRunning = false;
let nppSubhourCrons: ReturnType<typeof cron.schedule>[] = [];

function stopNppSubhourCrons(): void {
  for (const job of nppSubhourCrons) job.stop();
  nppSubhourCrons = [];
}

/**
 * Share-fill orphan recovery sweep. Staggered to :07/:22/:37/:52
 * so it never fires on a turn tick (:00/:30) or the stock refresh (:15),
 * and runs 4x/hour so a crash-orphaned receipt waits at most ~15 minutes.
 * Offset slots double as the test selector (see `findScheduledCallback` in cron.test.ts).
 */
export const SHARE_FILL_RECOVERY_SCHEDULE = "7,22,37,52 * * * *";

/** Money-journal prune: one small batch a minute (see retention/moneyJournalPrune.ts). */
export const MONEY_JOURNAL_PRUNE_SCHEDULE = "* * * * *";

/**
 * Quarter-hour market tick; :00 and :30 (the turn and the half-hour tick, in either
 * order under TURN_CRON_MINUTE) run it themselves.
 */
export const MARKET_TICK_SCHEDULE = "15,45 * * * *";

/** Patreon benefits and grace expiry are reconciled four times each UTC day. */
export const PATREON_RECONCILIATION_SCHEDULE = "13 */6 * * *";

const HISTORY_RETENTION_SCHEDULE = "42 4 * * *";

/**
 * Get the cron schedule expression based on game state fastMode setting.
 * - Normal mode: "0 * * * *" (top of every hour), or "30 * * * *" with TURN_CRON_MINUTE=30
 * - Fast mode: "0,30 * * * *" (every 30 minutes)
 */
function getCronSchedule(fastMode?: boolean): string {
  return turnCronSchedule(TURN_CRON_MINUTE, fastMode);
}

/**
 * Initialize and start the cron job for turn processing
 * Runs at the top of every hour by default, or every 30 minutes if fastMode is enabled
 */
export async function initializeCronJobs(): Promise<boolean> {
  const env = serverEnv();
  assertCronOwner(env);
  if (
    env.NODE_ENV === "production" &&
    (!shouldStartHostedBackgroundServices(env) ||
      env.CRON_OWNER === "none" ||
      (env.CRON_OWNER === "worker") !== isTurnWorkerProcess(env))
  ) {
    logger.warn("Cron", "This process does not own the cron schedule");
    return false;
  }
  nativePushCron?.stop();
  nativePushCron = null;
  if (runtimeConfig.nativePushEnabled() && !runtimeConfig.singleplayer()) {
    nativePushCron = cron.schedule("* * * * *", async () => {
      if (pushDispatchRunning) return;
      pushDispatchRunning = true;
      try {
        await dispatchNativePush(await getDb());
      } catch {
        logger.warn("NativePush", "Dispatch unavailable; retrying next sweep");
      } finally {
        pushDispatchRunning = false;
      }
    });
  }
  // Ensure game state exists
  await initializeGameState();

  // Stop existing cron jobs if any
  if (cronJob) {
    cronJob.stop();
  }
  if (stockExchangeRefreshCron) {
    stockExchangeRefreshCron.stop();
  }
  stopNppSubhourCrons();
  if (fogOfWarCron) {
    fogOfWarCron.stop();
  }
  if (backupCron) {
    backupCron.stop();
  }
  if (stuckLockRecoveryCron) {
    stuckLockRecoveryCron.stop();
  }
  if (staleLockWatchdogCron) {
    staleLockWatchdogCron.stop();
  }
  if (playerEventsSweepCron) {
    playerEventsSweepCron.stop();
  }
  if (shareFillRecoveryCron) {
    shareFillRecoveryCron.stop();
  }
  if (patreonReconcileCron) {
    patreonReconcileCron.stop();
    patreonReconcileCron = null;
  }

  // Get current game state to determine schedule
  const gameState = await getGameState();
  const schedule = getCronSchedule(gameState?.fastMode);
  const scheduleDescription = gameState?.fastMode
    ? "every 30 minutes"
    : TURN_CRON_MINUTE === 0
      ? "the top of every hour"
      : `minute ${TURN_CRON_MINUTE} of every hour`;

  // Create cron job with dynamic schedule based on fastMode
  cronJob = cron.schedule(
    schedule,
    async () => {
      // Tick-fired log is outside Sentry.withMonitor on purpose: it proves the
      // node-cron scheduler ran the callback at the expected time. When the
      // Sentry monitor goes silent while the container is alive, presence or
      // absence of this log distinguishes a scheduler problem from a withMonitor problem.
      const tickStartedAt = Date.now();
      try {
        logger.info("Cron", "tick fired", { at: new Date(tickStartedAt).toISOString() });
        // The check-in tracks scheduler liveness across all turn outcomes.
        const outcome = await Sentry.withMonitor(
          TURN_CRON_MONITOR_SLUG,
          async (): Promise<ScheduledTurnOutcome> => {
            try {
              const currentState = await getGameState();
              const modeLabel = currentState?.fastMode ? "Fast Mode" : "Cron";
              logger.info(modeLabel, "Turn check triggered", { at: new Date().toISOString() });

              if (!currentState) {
                logger.info("Cron", "Game state not found, skipping turn");
                return "skipped";
              }

              if (!currentState.isActive) {
                logger.info("Cron", "Turn system is not active, skipping turn");
                return "skipped";
              }

              if (currentState.isProcessing) {
                // If the heartbeat is fresh, a real turn is in progress — skip.
                // If it's stale (or missing while updatedAt is old), the previous
                // process likely died mid-turn; fall through so processTurn's
                // findOneAndUpdate-based stale-lock takeover can repossess the
                // lock. Otherwise the cron would skip forever on a permanently
                // stuck isProcessing flag.
                const lockState = getProcessingLockState(currentState);
                if (!lockState.isStale) {
                  logger.info("Cron", "Turn processing skipped; turn already in progress", {
                    source: "primary",
                    outcome: "skipped",
                    reason: "lock",
                  });
                  return "skipped";
                }
                logger.warn(
                  "Cron",
                  "Stale processing lock detected; allowing processTurn to take over",
                  { lastTouch: lockState.lastTouch?.toISOString() ?? null }
                );
              }

              return logScheduledTurnResult("primary", await runTurnWithHeapDiagnostics("primary"));
            } catch (error) {
              logCronJobError("turn", "Error in turn processing", error, {
                source: "primary",
                outcome: "failed",
              });
              return "failed";
            }
          },
          TURN_CRON_MONITOR_CONFIG
        );
        logger.info("Cron", "tick completed", { durationMs: Date.now() - tickStartedAt, outcome });
      } catch (err) {
        // If Sentry.withMonitor itself throws, swallow the rejection so the
        // node-cron callback resolves cleanly — an unhandledRejection here
        // would route through crashCapture and exit the process, breaking
        // the next tick. The log line preserves the timing for diagnosis.
        try {
          Sentry.withScope((scope) => {
            scope.setTag("op", "withMonitor");
            logger.error("turnCron", "tick failed (withMonitor threw)", err, {
              durationMs: Date.now() - tickStartedAt,
            });
          });
        } catch {
          // Sentry SDK could itself be the failure mode — never let the
          // capture call re-throw and bring down the cron callback.
        }
      }
    },
    {
      // UTC so DST transitions don't skip (spring-forward) or duplicate
      // (fall-back) cron fires. The game-clock advances 1 turn per cron fire,
      // so a TZ that shifts off DST would cause the game clock to drift by
      // ~1h twice a year. UTC is DST-immune.
      timezone: "UTC",
    }
  );

  backupStatusCron?.stop();
  if (
    runtimeConfig.nodeEnv() === "production" &&
    shouldStartHostedBackgroundServices(serverEnv())
  ) {
    backupStatusCron = cron.schedule(
      "0 13 * * *",
      async () => {
        const startedAt = Date.now();
        try {
          await checkBackupStatus();
          logger.info("Cron", "Backup status check finished", {
            durationMs: Date.now() - startedAt,
          });
        } catch {
          logger.error("Cron", "Backup status check failed", undefined, { job: "backupStatus" });
        }
      },
      { timezone: "UTC" }
    );
  }

  // Backup turn half an hour after the turn (:30, or :00 with TURN_CRON_MINUTE=30);
  // only fires if the primary missed.
  backupCron = cron.schedule(
    backupTurnSchedule(TURN_CRON_MINUTE),
    async () => {
      try {
        const currentState = await getGameState();
        if (!currentState?.isActive) return;
        if (currentState.fastMode) return; // fastMode handles :30 via main cron

        if (currentState.isProcessing) {
          // Same stuck-lock recovery as primary cron: a stale lock means the
          // prior turn died mid-process; fall through so processTurn's
          // takeover can recover. Otherwise the backup path is also dead.
          const lockState = getProcessingLockState(currentState);
          if (!lockState.isStale) {
            logger.info("Cron", "Backup turn skipped; turn already in progress", {
              source: "backup",
              outcome: "skipped",
              reason: "lock",
            });
            return;
          }
          logger.warn(
            "Cron",
            "Stale processing lock detected on backup tick; allowing processTurn to take over",
            { lastTouch: lockState.lastTouch?.toISOString() ?? null }
          );
        }

        const now = new Date();
        const shouldFire = await shouldFireBackupTurn(now, currentState);
        if (!shouldFire) {
          logger.info("Cron", "Backup turn skipped; primary already processed this hour");
          // The hour's turn ran, so the half hour carries the half tick
          // instead: election results, half of the coming turn's growth,
          // inflation and exchange-rate step, then the market tick. Race
          // deadlines, campaign money and production stay on the hour.
          try {
            const tick = await trackCheckpoint("half-hour", () =>
              runHalfHourTick(now, undefined, currentState)
            );
            if (tick) logger.info("Cron", "Half-hour tick ran", { ...tick });
          } catch (error) {
            logCronJobError("halfHourTick", "Half-hour tick failed", error);
          }
          return;
        }

        logScheduledTurnResult("backup", await runTurnWithHeapDiagnostics("backup"));
      } catch (error) {
        logCronJobError("backupTurn", "Error in backup turn processing", error, {
          source: "backup",
          outcome: "failed",
        });
      }
    },
    { timezone: "UTC" }
  );

  // Stuck-lock recovery sweep. STRICTLY a recovery path: it never starts a
  // turn that is merely due, only repossesses one whose lock has gone stale.
  //
  // When a process dies mid-turn (SIGTERM, heapWatchdog, OOM),
  // gameState.isProcessing is left set with a frozen heartbeat. The turn cron
  // only ticks at :00 and :30, so without this sweep a wedged turn can sit for
  // most of an hour. Sweeping every 5 minutes bounds the wedge to roughly the
  // stale window plus 5 minutes.
  //
  // TURN_LOCK_STALE_MS (20 min) is deliberately NOT shortened: it is the safety
  // interlock that stops a second process stealing the lock from a turn that is
  // alive but not heart-beating (a long synchronous stretch starves the 30s
  // heartbeat timer).
  stuckLockRecoveryCron = cron.schedule(
    "*/5 * * * *",
    async () => {
      try {
        const currentState = await getGameState();
        if (!currentState?.isActive) return;
        // Nothing held → nothing to recover. Never fall through to processTurn
        // here; starting a turn is the :00 / :30 crons' job, not this sweep's.
        if (!currentState.isProcessing) return;

        // Only ever repossess a TURN lock. gameState's processing lock is shared
        // with other long operations — the forex migration takes it as
        // processingKind "forexMigration" — and processTurn's own crash-recovery
        // guard (shouldRecoverCrashedTurn) bails on a non-turn kind, which means
        // it would fall through and run a NORMAL turn instead. Since this sweep
        // fires on every 5-minute boundary rather than only at :00/:30, that
        // would advance the game clock at an arbitrary time off the hour.
        // Clearing a stranded migration lock is the admin Reset Lock's job, not
        // this sweep's: taking it over could corrupt a half-applied migration.
        if (currentState.processingKind !== "turn") return;
        // A held lock waits for a person (see the hold runbook in turnSystem.ts).
        if (currentState.processingHoldReason) return;

        const lockState = getProcessingLockState(currentState);
        if (!lockState.isStale) return;

        // Deliberately MORE conservative than the :00/:30 crons, which act as
        // soon as the lock is stale at TURN_LOCK_STALE_MS.
        //
        // This sweep runs every 5 minutes instead of every 30, so it is far likelier
        // to catch a turn in the window where it is merely blocked (a long synchronous
        // stretch starves the 30s heartbeat timer) rather than dead. A dead holder
        // never heartbeats again, so waiting a second full window costs it nothing; a
        // blocked one gets that much longer to recover and keep its lock. Worst-case
        // wedge stays bounded well under the up-to-an-hour this sweep exists to fix.
        const lastTouchMs = lockState.lastTouch?.getTime();
        const lockAgeMs = lastTouchMs === undefined ? Infinity : Date.now() - lastTouchMs;
        if (lockAgeMs < STUCK_LOCK_SWEEP_MIN_AGE_MS) return;

        if (currentState.processingAbandonedAt) {
          const result = await runTurnWithHeapDiagnostics("stuckLockSweep");
          logger.info("Cron", "Stuck-lock sweep result", { result });
          return;
        }
        const abandoned = await gameStateCollection(await getDb()).updateOne(
          {
            _id: "current",
            isProcessing: true,
            processingKind: "turn",
            processingHoldReason: null,
            processingAbandonedAt: null,
            processingHolderId: currentState.processingHolderId ?? null,
            processingHeartbeatAt: currentState.processingHeartbeatAt ?? null,
            updatedAt: currentState.updatedAt,
          },
          { $set: { processingAbandonedAt: new Date(), updatedAt: new Date() } }
        );
        if (abandoned.modifiedCount !== 1) return;
        alertOps(new Error("Stuck turn lock taken over by sweep"), {
          level: "fatal",
          tags: { component: "stuck-lock-sweep" },
        });

        logger.warn(
          "Cron",
          "Stuck-lock sweep: stale processing lock; allowing processTurn to take over",
          {
            lastTouch: lockState.lastTouch?.toISOString() ?? null,
            processingPhase: currentState.processingPhase ?? null,
            processingTargetTurn: currentState.processingTargetTurn ?? null,
          }
        );
        try {
          void captureServerProductEvent(
            "turn_lock_stuck",
            {
              lock_age_ms: Number.isFinite(lockAgeMs) ? lockAgeMs : -1,
              phase: currentState.processingPhase ?? "unknown",
            },
            {
              iteration: currentState.iteration,
              turn: currentState.processingTargetTurn ?? currentState.currentTurn,
            }
          );
        } catch {
          // Telemetry cannot prevent turn recovery.
        }
        // Telemetry must never gate recovery: if the Sentry SDK is itself the
        // failure mode, a throw here would skip the takeover below and leave
        // the game wedged — the exact outcome this sweep exists to prevent.
        try {
          Sentry.captureMessage("Stuck turn lock recovered by sweep", {
            level: "warning",
            fingerprint: ["stuck-turn-lock-sweep"],
            tags: {
              processingPhase: currentState.processingPhase ?? "unknown",
              lockAgeMinutes: Number.isFinite(lockAgeMs)
                ? Math.floor(lockAgeMs / 60_000)
                : "unknown",
            },
            extra: {
              lastTouch: lockState.lastTouch?.toISOString() ?? null,
              processingPhase: currentState.processingPhase ?? null,
              processingTargetTurn: currentState.processingTargetTurn ?? null,
            },
          });
        } catch {
          // Deliberately swallowed — see above.
        }

        const result = await runTurnWithHeapDiagnostics("stuckLockSweep");
        logger.info("Cron", "Stuck-lock sweep result", { result });
      } catch (error) {
        logCronJobError("stuckLockSweep", "Error in stuck-lock recovery sweep", error);
      }
    },
    { timezone: "UTC" }
  );

  // Fast stale-lock watchdog (turnResilienceStage >= 1). Every minute it checks
  // whether the turn lock's heartbeat is more than a few minutes old and, if so,
  // takes the lock over by compare-and-set on the holder it read, then runs the
  // normal turn, which resumes from the recorded step. At stage 0 it does nothing
  // and the 20 minute rules above stay in force.
  staleLockWatchdogCron = cron.schedule(
    "* * * * *",
    async () => {
      if (staleLockWatchdogRunning) return;
      staleLockWatchdogRunning = true;
      try {
        const db = await getDb();
        const config = await gameConfigCollection(db).findOne(
          { _id: "default" },
          { projection: { turnResilienceStage: 1, simSandbox: 1 } }
        );
        const stage = resolveTurnResilienceStage({
          configStage: config?.turnResilienceStage,
          simSandbox: config?.simSandbox === true,
          envStage: workerConfig.turnResilienceStage(),
        });
        if (stage < 1) return;
        if (!(await tryFastStaleLockTakeover(db, stage))) return;
        logger.warn("Cron", "Stale-lock watchdog took over a turn lock; resuming the turn");
        alertOps(new Error("Stale turn lock taken over by watchdog"), {
          level: "fatal",
          tags: { component: "stale-lock-watchdog" },
        });
        try {
          Sentry.captureMessage("Stale turn lock taken over by watchdog", {
            level: "warning",
            fingerprint: ["stale-turn-lock-watchdog"],
          });
        } catch {
          // Telemetry must not gate recovery.
        }
        const result = await runTurnWithHeapDiagnostics("staleLockWatchdog");
        logger.info("Cron", "Stale-lock watchdog result", { success: result.success });
      } catch (error) {
        logger.error("Cron", "Error in stale-lock watchdog", error, { job: "staleLockWatchdog" });
      } finally {
        staleLockWatchdogRunning = false;
      }
    },
    { timezone: "UTC" }
  );

  // Quarter-hour market tick: true re-price, sentiment and order flow, and a
  // 15-minute market cap point. :00 is the turn and :30 the half-hour tick,
  // which both include it.
  stockExchangeRefreshCron = cron.schedule(
    MARKET_TICK_SCHEDULE,
    async () => {
      try {
        const tick = await trackCheckpoint("markets", () => runMarketTick());
        if (tick) logger.info("Cron", "Market tick ran", { ...tick, at: new Date().toISOString() });
        else logger.info("Cron", "Market tick skipped (inactive or turn in progress)");
      } catch (error) {
        logCronJobError("stockExchange", "Market tick failed", error);
      }
    },
    { timezone: "UTC" }
  );

  if (!runtimeConfig.singleplayer()) {
    const nppSlots = [
      { offset: 12, retryOffset: 16, group: "postTurn", checkpoint: "npp-post-turn" },
      { offset: 19, retryOffset: 26, group: "groupA", checkpoint: "npp-group-a" },
      { offset: 39, group: "groupB", checkpoint: "npp-group-b" },
      { offset: 48, group: "preTurn", checkpoint: "npp-pre-turn" },
    ] as const;
    nppSubhourCrons = nppSlots.map(({ offset, group, checkpoint, ...retry }) =>
      cron.schedule(
        `${(TURN_CRON_MINUTE + offset) % 60}${"retryOffset" in retry ? `,${(TURN_CRON_MINUTE + retry.retryOffset) % 60}` : ""} * * * *`,
        async () => {
          try {
            const tick = await trackCheckpoint(checkpoint, () => runNppSubhourTick(group));
            if (tick) logger.info("Cron", "NPP sub-hour tick", { group, ...tick });
          } catch (error) {
            logger.error("Cron", "NPP sub-hour tick failed", error, { group });
            Sentry.captureException(error, { tags: { component: "cron", job: checkpoint } });
          }
        },
        { timezone: "UTC" }
      )
    );
  }

  fogOfWarCron = cron.schedule(
    turnCronSchedule(TURN_CRON_MINUTE),
    async () => {
      try {
        // Skip when the turn cron is paused (manual or auto-drift) — fog of
        // war advances against game-clock state, so we don't burn cycles
        // updating against a frozen game world.
        const currentState = await getGameState();
        if (!currentState?.isActive) {
          logger.info("Cron", "Fog of war skipped; turn system inactive");
          return;
        }
        await updateCampaignFogOfWar();
        logger.info("Cron", "Fog of war updated", { at: new Date().toISOString() });
      } catch (error) {
        logCronJobError("fogOfWar", "Fog of war update failed", error);
      }
    },
    { timezone: "UTC" }
  );

  playerEventsSweepCron = cron.schedule(
    "*/15 * * * *",
    async () => {
      try {
        const currentState = await getGameState();
        if (!currentState?.isActive) {
          return;
        }
        const db = await getDb();
        const swept = await sweepPlayerRandomEventsRealtime(db, currentState.currentTurn);
        if (swept > 0) {
          logger.info("Cron", "Player random events swept", { swept });
        }
      } catch (error) {
        logCronJobError("playerEventsSweep", "Player random events sweep failed", error);
      }
    },
    { timezone: "UTC" }
  );

  // API abuse detection is independent of the game clock — it scans request
  // telemetry, not game state — so it runs regardless of whether turns are active.
  apiAbuseScanCron = cron.schedule(
    "0 * * * *",
    async () => {
      try {
        const db = await getDb();
        const scan = await persistApiAbuseScan(db);
        if (scan.flaggedActors > 0) {
          logger.info("Cron", "API abuse scan flagged actors", {
            flaggedActors: scan.flaggedActors,
          });
        }
      } catch (error) {
        logCronJobError("apiAbuseScan", "API abuse scan failed", error);
      }
    },
    { timezone: "UTC" }
  );

  // Daily history-retention pass: archive old rows to R2 and delete/downsample.
  // Runs a real pass only when RETENTION_ENABLED=1; otherwise a harmless dry-run
  // so the manifest is logged without touching data.
  retentionCron = cron.schedule(HISTORY_RETENTION_SCHEDULE, runDailyRetention, {
    timezone: "UTC",
    noOverlap: true,
  });

  // Money-journal pruning: ledgerEntries and terminal bankMoneyMoves older than
  // 168 turns. Runs every minute between turns (skips while a turn holds the
  // lock), deleting one small batch per journal each run, so a long-lived world
  // drains its backlog in short deletes instead of one long one.
  moneyJournalPruneCron = cron.schedule(
    MONEY_JOURNAL_PRUNE_SCHEDULE,
    async () => {
      try {
        const db = await getDb();
        const result = await pruneMoneyJournals(db);
        const receiptResult = await pruneProducerReceipts(db).catch((err) => {
          Sentry.captureException(err, {
            tags: { component: "cron", job: "producerReceiptPrune" },
          });
          return null;
        });
        if (
          result.ledgerEntries > 0 ||
          result.bankMoneyMoves > 0 ||
          (receiptResult && (receiptResult.prunedTurns > 0 || receiptResult.deletedChunks > 0))
        ) {
          logger.info("Cron", "Retention prune completed", {
            cutoffTurn: result.cutoff,
            bankMoneyMoves: result.bankMoneyMoves,
            ledgerEntries: result.ledgerEntries,
            prunedReceiptTurns: receiptResult?.prunedTurns ?? 0,
            deletedReceiptChunks: receiptResult?.deletedChunks ?? 0,
          });
        }
      } catch (error) {
        logCronJobError("moneyJournalPrune", "Money-journal prune failed", error);
      }
    },
    { timezone: "UTC" }
  );

  // Alt-detection compute pass (forensics/alt-detection rework plan §3.2,
  // Phase 6 T6.1). Deliberately an HOURLY CRON, not a turn phase — an owner
  // decision to keep this off the turn loop (plan §7 open question 3).
  // Independent of the game clock (like the API abuse scan above): alt
  // evidence (shared devices/IPs/funding/wire patterns) stays meaningful
  // even while turns are paused, so this runs regardless of
  // `gameState.isActive`. `runAltScoring` is itself gated on
  // `isAltScoringEnabled()` and never throws — it's a cheap no-op read of
  // one gameConfig doc when the flag is off.
  altScoringCron = cron.schedule(
    "45 * * * *",
    async () => {
      try {
        const db = await getDb();
        const result = await runAltScoring(db);
        if (result.enabled) {
          logger.info("Cron", "Alt scoring pass completed", {
            candidateCount: result.candidateCount,
            linksWritten: result.linksWritten,
            linksComputed: result.linksComputed,
            clustersWritten: result.clustersWritten,
            clustersComputed: result.clustersComputed,
            clustersOpened: result.clustersOpened,
            durationMs: result.durationMs,
          });
        }
        if (result.error) {
          logger.error("Cron", "Alt scoring pass reported an error", result.error);
        }
      } catch (error) {
        // Belt-and-suspenders — runAltScoring already catches internally,
        // but a cron callback throwing would still be worth capturing.
        logCronJobError("altScoring", "Alt scoring pass failed", error);
      }
    },
    { timezone: "UTC" }
  );

  // Daily "new suspicious rings" digest (forensics-v2 Wave 2, scale/learning
  // §C). Staggered well clear of the hourly alt-scoring pass (:45) and the
  // retention pass so it always summarizes a fully-recomputed
  // `altClusters` snapshot. Independent of the game clock, same rationale as
  // `altScoringCron` above. `runAltDigest` is itself gated on
  // `isAltScoringEnabled()` and never throws — a cheap no-op when the flag
  // is off or there's nothing new to report.
  altDigestCron = cron.schedule(
    "0 13 * * *",
    async () => {
      try {
        const db = await getDb();
        const result = await runAltDigest(db);
        if (result.enabled && result.newClusterCount > 0) {
          logger.info("Cron", "Alt digest pass completed", {
            newClusterCount: result.newClusterCount,
            reportedInBody: result.reportedInBody,
            posted: result.posted,
            webhookConfigured: result.webhookConfigured,
            durationMs: result.durationMs,
          });
        }
        if (result.error) {
          logger.error("Cron", "Alt digest pass reported an error", result.error);
        }
      } catch (error) {
        // Belt-and-suspenders — runAltDigest already catches internally,
        // but a cron callback throwing would still be worth capturing.
        logCronJobError("altDigest", "Alt digest pass failed", error);
      }
    },
    { timezone: "UTC" }
  );

  logger.info("Cron", "Cron jobs initialized", { turnSchedule: scheduleDescription });
  logger.info(
    "Cron",
    "Market tick (prices + 15-minute market cap) runs at :15 and :45; :00 and :30 cover the rest."
  );
  logger.info("Cron", "Fog of war will update every hour.");
  logger.info("Cron", "Player random events will sweep every 15 minutes.");
  logger.info("Cron", "API abuse detection will scan every hour.");
  const [retentionMinute, retentionHour] = HISTORY_RETENTION_SCHEDULE.split(" ");
  logger.info("Cron", "History retention scheduled", {
    at: `${retentionHour.padStart(2, "0")}:${retentionMinute.padStart(2, "0")} UTC`,
    dryRun: !runtimeConfig.retentionEnabled(),
  });
  logger.info("Cron", "Stuck turn-lock recovery sweep will run every 5 minutes.");
  // Share-fill orphan recovery. Deliberately NOT a turn phase: the receipt
  // scan is an N+1 query that must not run inside processTurn, so this sweep
  // re-drives lonely receipts with a bounded fair pass. Deferrable by design:
  // while a turn holds the processing lock (fresh OR stale, since a stale lock
  // may still be a live blocked turn) the pass is skipped and retried next
  // tick. No world or a paused world means nothing to recover. The pass never
  // throws and carries its own concurrency guard, so overlapping ticks collapse.
  shareFillRecoveryCron = cron.schedule(
    SHARE_FILL_RECOVERY_SCHEDULE,
    async () => {
      try {
        const currentState = await getGameState();
        if (!currentState || !currentState.isActive) {
          logger.info("Cron", "Share-fill recovery skipped - world inactive");
          return;
        }
        if (currentState.isProcessing) {
          logger.info("Cron", "Share-fill recovery skipped; turn in progress");
          return;
        }
        const summary = await runShareFillRecoveryPass(await getDb());
        if (summary.status === "skipped-concurrent") {
          logger.info("Cron", "Share-fill recovery skipped; previous pass still running");
        } else if (summary.status === "failed") {
          logger.info("Cron", "Share-fill recovery pass failed; retrying next sweep");
        } else if (summary.recovered > 0 || summary.incomplete > 0) {
          logger.info("Cron", "Share-fill recovery completed", {
            examined: summary.examined,
            recovered: summary.recovered,
            incomplete: summary.incomplete,
          });
        }
      } catch (error) {
        logCronJobError("shareFillRecovery", "Share-fill recovery sweep failed", error);
      }
    },
    { timezone: "UTC" }
  );

  // Patreon reconciliation writes supporter benefits, so only the dedicated
  // hosted turn worker owns this schedule. The API endpoint remains available
  // for authenticated dry-runs and explicit operator applies.
  if (
    runtimeConfig.nodeEnv() === "production" &&
    isCronWorkerProcess(serverEnv()) &&
    shouldStartHostedBackgroundServices(serverEnv()) &&
    // Sandboxes do not inherit the creator token or reconcile live supporters.
    (servicesConfig.sentryEnvironment() !== "sandbox" ||
      !!servicesConfig.patreonCreatorToken()?.trim())
  ) {
    patreonReconcileCron = cron.schedule(
      PATREON_RECONCILIATION_SCHEDULE,
      async () => {
        if (patreonReconcileRunning) return;
        patreonReconcileRunning = true;
        try {
          const result = await runPatreonReconcile(await getDb(), true);
          logger.info("Cron", "Patreon reconciliation completed", { ...result.counts });
        } catch (error) {
          if (!(error instanceof PatreonReconcileLockBusyError)) {
            logger.warn("Cron", "Patreon reconciliation failed; it will retry on the next pass");
            Sentry.captureMessage("Patreon reconciliation cron failed", {
              level: "error",
              tags: {
                component: "cron",
                job: "patreonReconcile",
                errorType: error instanceof Error ? error.name : "UnknownError",
              },
            });
          }
        } finally {
          patreonReconcileRunning = false;
        }
      },
      { timezone: "UTC" }
    );
    logger.info("Cron", "Patreon reconciliation will run every six hours on the hosted worker.");
  }

  logger.info("Cron", "Alt-detection scoring will run every hour at :45 (flag-gated).");
  logger.info(
    "Cron",
    "Alt digest (new suspicious rings) will run daily at 13:00 UTC (flag-gated)."
  );
  logger.info("Cron", "Share-fill recovery sweep will run at :07/:22/:37/:52 UTC.");
  return true;
}

/**
 * Restart the cron job with a new schedule (e.g., when toggling fastMode).
 *
 * Only the process that already runs the schedule rebuilds it. With
 * CRON_OWNER=worker the admin toggle executes in the web process, which owns no
 * cron; re-initialising there would start a second turn scheduler beside the
 * worker. Returns false when this process owns no schedule (restart the worker
 * to apply a new one).
 */
export async function restartCronWithSchedule(): Promise<boolean> {
  if (!cronJob) {
    logger.info(
      "Cron",
      "No schedule in this process; restart the turn worker to apply the change."
    );
    return false;
  }
  if (cronJob) {
    cronJob.stop();
    cronJob = null;
  }
  if (stockExchangeRefreshCron) {
    stockExchangeRefreshCron.stop();
    stockExchangeRefreshCron = null;
  }
  stopNppSubhourCrons();
  if (backupCron) {
    backupCron.stop();
    backupCron = null;
  }
  backupStatusCron?.stop();
  backupStatusCron = null;
  if (stuckLockRecoveryCron) {
    stuckLockRecoveryCron.stop();
    stuckLockRecoveryCron = null;
  }
  if (staleLockWatchdogCron) {
    staleLockWatchdogCron.stop();
    staleLockWatchdogCron = null;
  }
  if (playerEventsSweepCron) {
    playerEventsSweepCron.stop();
    playerEventsSweepCron = null;
  }
  if (apiAbuseScanCron) {
    apiAbuseScanCron.stop();
    apiAbuseScanCron = null;
  }
  if (retentionCron) {
    retentionCron.stop();
    retentionCron = null;
  }
  if (moneyJournalPruneCron) {
    moneyJournalPruneCron.stop();
    moneyJournalPruneCron = null;
  }
  if (altScoringCron) {
    altScoringCron.stop();
    altScoringCron = null;
  }
  if (altDigestCron) {
    altDigestCron.stop();
    altDigestCron = null;
  }
  if (shareFillRecoveryCron) {
    shareFillRecoveryCron.stop();
    shareFillRecoveryCron = null;
  }
  if (patreonReconcileCron) {
    patreonReconcileCron.stop();
    patreonReconcileCron = null;
  }
  await initializeCronJobs();
  return true;
}

/**
 * Stop the cron job
 */
export function stopCronJobs() {
  nativePushCron?.stop();
  nativePushCron = null;
  if (cronJob) {
    cronJob.stop();
    cronJob = null;
  }
  if (stockExchangeRefreshCron) {
    stockExchangeRefreshCron.stop();
    stockExchangeRefreshCron = null;
  }
  stopNppSubhourCrons();
  if (fogOfWarCron) {
    fogOfWarCron.stop();
    fogOfWarCron = null;
  }
  if (backupCron) {
    backupCron.stop();
    backupCron = null;
  }
  backupStatusCron?.stop();
  backupStatusCron = null;
  if (stuckLockRecoveryCron) {
    stuckLockRecoveryCron.stop();
    stuckLockRecoveryCron = null;
  }
  if (staleLockWatchdogCron) {
    staleLockWatchdogCron.stop();
    staleLockWatchdogCron = null;
  }
  if (playerEventsSweepCron) {
    playerEventsSweepCron.stop();
    playerEventsSweepCron = null;
  }
  if (apiAbuseScanCron) {
    apiAbuseScanCron.stop();
    apiAbuseScanCron = null;
  }
  if (retentionCron) {
    retentionCron.stop();
    retentionCron = null;
  }
  if (moneyJournalPruneCron) {
    moneyJournalPruneCron.stop();
    moneyJournalPruneCron = null;
  }
  if (altScoringCron) {
    altScoringCron.stop();
    altScoringCron = null;
  }
  if (altDigestCron) {
    altDigestCron.stop();
    altDigestCron = null;
  }
  if (shareFillRecoveryCron) {
    shareFillRecoveryCron.stop();
    shareFillRecoveryCron = null;
  }
  if (patreonReconcileCron) {
    patreonReconcileCron.stop();
    patreonReconcileCron = null;
  }
  logger.info("Cron", "Cron jobs stopped");
}

/**
 * Get cron job status
 */
export function getCronStatus(): { running: boolean } {
  return {
    running: cronJob !== null,
  };
}
