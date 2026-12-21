// The turn schedule lives in its own process so web restarts leave turns running.
import { configuredBuildCommit } from "@/lib/config/deployment";
import { runStartupPreflight } from "@/lib/config/preflight";
import { isCronWorkerProcess, shouldStartHostedBackgroundServices } from "@/lib/startupMode";
import { markTurnWorkerProcess, startTurnRequestPolling } from "@/lib/turn/turnWorkerHandoff";
import { requestTurnShutdownDrain, waitForActiveTurnDrain } from "@/lib/turn/turnShutdownDrain";
import { resumeAbandonedTurnOnStartup } from "@/lib/turn/turnStartupResume";

const TURN_DRAIN_TIMEOUT_MS = 20_000;
const SOFT_HEAP_DRAIN_TIMEOUT_MS = 120_000;
const SHUTDOWN_TIMEOUT_MS = 2500;
/** The prod worker container stops after 30s; leave room for lock release and drain. */
const TOTAL_SHUTDOWN_BUDGET_MS = 26_000;
const MIN_DEFERRED_WORK_SHUTDOWN_MS = 2_000;

export async function main(): Promise<void> {
  if (!isCronWorkerProcess(process.env)) {
    throw new Error("Refusing to start without CRON_OWNER=worker");
  }
  if (!shouldStartHostedBackgroundServices(process.env)) {
    throw new Error("Refusing to start because hosted background services are disabled");
  }
  runStartupPreflight(process.env, "worker");

  // Long turn aggregations need a socket timeout beyond the web default.
  process.env.MONGODB_SOCKET_TIMEOUT_MS ||= String(5 * 60_000);
  markTurnWorkerProcess(process.env);

  // Unlike next start, this entry point does not run instrumentation.ts.
  // Initialize the same error and memory reporting before loading the cron
  // graph so failed worker boots and missed turns are observable.
  const build = configuredBuildCommit(process.env) || null;
  process.env.SENTRY_RELEASE ||= build || "unknown";
  await import("../sentry.server.config");
  const { installCrashCapture } = await import("@/lib/observability/crashCapture");
  installCrashCapture();
  let stopping = false;
  let forceExitStarted = false;
  let stopPolling: ReturnType<typeof startTurnRequestPolling> | undefined;
  const workerHandles: {
    stopCron?: () => void;
    releaseLock?: (reason: string) => Promise<boolean>;
  } = {};

  const drainWorker = async (
    signal: string,
    drainTimeoutMs: number,
    deferredBudgetMs: number
  ): Promise<boolean> => {
    stopping = true;
    const shutdownStartedAt = Date.now();
    stopPolling?.();
    requestTurnShutdownDrain(signal);
    console.log(
      `[turn-worker] ${signal} received, stopping cron and waiting up to ${drainTimeoutMs}ms for active turn phase boundary`
    );
    try {
      workerHandles.stopCron?.();
    } catch (err) {
      console.error("[turn-worker] stopCronJobs failed:", err);
    }
    const drained = await waitForActiveTurnDrain(drainTimeoutMs);
    if (drained) {
      console.log("[turn-worker] active turn drained cleanly at phase boundary");
    } else {
      console.warn(
        "[turn-worker] active turn did not reach a phase boundary in time; falling back to lock abandon"
      );
      if (workerHandles.releaseLock) {
        try {
          await Promise.race([
            workerHandles.releaseLock(signal),
            new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
          ]);
        } catch (err) {
          console.error("[turn-worker] lock release failed:", err);
        }
      }
    }
    const { drainDeferredTurnWorkWithin, pendingDeferredTurnWork } =
      await import("@/lib/turn/deferredTurnWork");
    if (pendingDeferredTurnWork() > 0) {
      const remainingMs = Math.max(
        MIN_DEFERRED_WORK_SHUTDOWN_MS,
        deferredBudgetMs - (Date.now() - shutdownStartedAt)
      );
      const finished = await drainDeferredTurnWorkWithin(remainingMs);
      console.log(`[turn-worker] deferred turn work ${finished ? "finished" : "abandoned"}`);
    }
    return drained;
  };

  if (process.env.NODE_ENV === "production") {
    const { startHeapWatchdog } = await import("@/lib/observability/heapWatchdog");
    const envCapBytes = Number(process.env.HEAP_WATCHDOG_RSS_CAP_BYTES);
    startHeapWatchdog({
      ...(Number.isFinite(envCapBytes) && envCapBytes > 0 ? { rssCapBytes: envCapBytes } : {}),
      softThresholdPct: 0.78,
      softRssThresholdPct: 0.78,
      thresholdPct: 0.88,
      rssThresholdPct: 0.9,
      drainTurn: async () =>
        drainWorker(
          "SIGHEAP",
          SOFT_HEAP_DRAIN_TIMEOUT_MS,
          SOFT_HEAP_DRAIN_TIMEOUT_MS + SHUTDOWN_TIMEOUT_MS
        ),
    });
  }

  const { initializeCronJobs, stopCronJobs } = await import("@/lib/cron");
  const { processTurn, releaseLocalProcessingLock } = await import("@/lib/turnSystem");
  workerHandles.stopCron = stopCronJobs;
  workerHandles.releaseLock = releaseLocalProcessingLock;

  const shutdown = async (signal: NodeJS.Signals) => {
    if (forceExitStarted) return;
    forceExitStarted = true;
    await drainWorker(signal, TURN_DRAIN_TIMEOUT_MS, TOTAL_SHUTDOWN_BUDGET_MS);
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  try {
    if (!(await initializeCronJobs())) {
      throw new Error("Cron initialization declined; turn request polling did not start");
    }
    if (stopping) {
      stopCronJobs();
      return;
    }
    console.log("[turn-worker] cron initialized, waiting for the clock");

    const { getDb } = await import("@/lib/mongodb");
    const db = await getDb();
    try {
      const { checkPersistedSectorTypes } =
        await import("@/lib/corporations/checkPersistedSectorTypes");
      await checkPersistedSectorTypes(db);
    } catch (error) {
      console.error("[sector-types] startup check failed:", error);
    }
    if (stopping) return;

    stopPolling = startTurnRequestPolling({
      db,
      build,
      processTurn,
      onCompleted: (request) => {
        console.log(
          `[turn-worker] turn request ${request.id} by ${request.requestedBy}: ${request.outcome}, ` +
            `${request.completed}/${request.count}. ${request.message ?? ""}`
        );
      },
      onError: (error) => console.error("[turn-worker] turn request tick failed:", error),
    });

    void resumeAbandonedTurnOnStartup({
      db,
      processTurn,
      isStopping: () => stopping,
    }).catch((error) => {
      console.error("[turn-worker] startup abandoned-turn resume failed:", error);
    });
  } catch (error) {
    process.off("SIGTERM", shutdown);
    process.off("SIGINT", shutdown);
    stopCronJobs();
    throw error;
  }
}
