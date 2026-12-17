// The turn schedule lives in its own process so web restarts leave turns running.
import { pathToFileURL } from "node:url";
import { configuredBuildCommit } from "@/lib/config/deployment";
import { runStartupPreflight } from "@/lib/config/preflight";
import { isCronWorkerProcess, shouldStartHostedBackgroundServices } from "@/lib/startupMode";
import { markTurnWorkerProcess, startTurnRequestPolling } from "@/lib/turn/turnWorkerHandoff";

const SHUTDOWN_TIMEOUT_MS = 2500;
/** The prod worker container stops after 30s; leave room for the lock release. */
const DEFERRED_WORK_SHUTDOWN_MS = 25_000;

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
  if (process.env.NODE_ENV === "production") {
    const { startHeapWatchdog } = await import("@/lib/observability/heapWatchdog");
    startHeapWatchdog({
      rssCapBytes: Number(process.env.HEAP_WATCHDOG_RSS_CAP_BYTES) || 5_000_000_000,
    });
  }

  const { initializeCronJobs, stopCronJobs } = await import("@/lib/cron");
  const { processTurn, releaseLocalProcessingLock } = await import("@/lib/turnSystem");
  let stopping = false;
  let stopPolling: ReturnType<typeof startTurnRequestPolling> | undefined;

  const shutdown = async (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    stopPolling?.();
    console.log(`[turn-worker] ${signal} received, stopping cron and releasing any turn lock`);
    try {
      stopCronJobs();
    } catch (err) {
      console.error("[turn-worker] stopCronJobs failed:", err);
    }
    try {
      await Promise.race([
        releaseLocalProcessingLock(signal),
        new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
      ]);
    } catch (err) {
      console.error("[turn-worker] lock release failed:", err);
    }
    const { drainDeferredTurnWorkWithin, pendingDeferredTurnWork } =
      await import("@/lib/turn/deferredTurnWork");
    if (pendingDeferredTurnWork() > 0) {
      const finished = await drainDeferredTurnWorkWithin(DEFERRED_WORK_SHUTDOWN_MS);
      console.log(`[turn-worker] deferred turn work ${finished ? "finished" : "abandoned"}`);
    }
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
  } catch (error) {
    process.off("SIGTERM", shutdown);
    process.off("SIGINT", shutdown);
    stopCronJobs();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error("[turn-worker] fatal:", error);
    process.exit(1);
  });
}
