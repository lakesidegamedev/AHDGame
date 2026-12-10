import * as Sentry from "@sentry/nextjs";
import {
  shouldStartHostedBackgroundServices,
  shouldRunCronInWebProcess,
  assertCronOwner,
} from "@/lib/startupMode";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const startedAt = performance.now();
    // Access through globalThis so Turbopack does not bind memoryUsage to the edge process shim.
    const memoryUsage = globalThis.process.memoryUsage;
    const debugBootHeap = process.env.AHD_DEBUG_BOOT_HEAP === "1";
    const entryMemory = debugBootHeap ? memoryUsage() : undefined;

    await import("./sentry.server.config");
    const { logger } = await import("@/lib/observability/logger");
    const { runStartupPreflight } = await import("@/lib/config/preflight");
    runStartupPreflight();

    function logBootHeap(step: string, snapshot?: ReturnType<typeof memoryUsage>): void {
      if (!debugBootHeap) return;
      const { heapUsed, heapTotal, rss, external } = snapshot ?? memoryUsage();
      logger.info("boot", step, {
        heapUsedMB: Math.round(heapUsed / 1_000_000),
        heapTotalMB: Math.round(heapTotal / 1_000_000),
        rssMB: Math.round(rss / 1_000_000),
        externalMB: Math.round(external / 1_000_000),
      });
    }

    logBootHeap("register() entry", entryMemory);
    logBootHeap("after Sentry and logger setup");

    // Capture unhandled rejections and uncaught exceptions from startup services.
    const { installCrashCapture } = await import("@/lib/observability/crashCapture");
    installCrashCapture();
    logBootHeap("after installCrashCapture");

    // Watch heap and RSS so we can report memory pressure before the host kills the process.
    // Development compilation can temporarily push native RSS above the deployment threshold.
    if (process.env.NODE_ENV === "production") {
      const { startHeapWatchdog } = await import("@/lib/observability/heapWatchdog");
      startHeapWatchdog({
        // Set the cap per service when the deployment's memory limit differs from 5 GB.
        rssCapBytes: Number(process.env.HEAP_WATCHDOG_RSS_CAP_BYTES) || 5_000_000_000,
      });
      logBootHeap("after startHeapWatchdog");
    }

    // Local UI work and singleplayer can skip the hosted database and background services.
    const hostedBackgroundEnabled = shouldStartHostedBackgroundServices(process.env);

    assertCronOwner(process.env);

    // Auto-seed on startup if the database is empty
    if (hostedBackgroundEnabled)
      try {
        const { getDb } = await import("@/lib/mongodb");
        logBootHeap("after mongodb import");
        const { runSeed } = await import("@/lib/admin/seed/runCoreSeed");
        // Keep modules that reach MongoDB inside the Node runtime guard.
        const { getGameStatePresetOrDefault } = await import("@/lib/db/collections/gameState");
        const db = await getDb();
        logBootHeap("after getDb (mongo connection ready)");
        const result = await runSeed({ db, preset: await getGameStatePresetOrDefault(db) });
        if (result.seeded) {
          logger.info("auto-seed", result.message);
        }
        logBootHeap("after runSeed");
      } catch (err) {
        logger.warn("auto-seed", "Seed skipped", {
          error: err instanceof Error ? err.message : err,
        });
      }

    // Apply the small audited set of data repairs that must ship atomically
    // with their runtime code. This is deliberately separate from auto-seed:
    // an already-populated world returns early from runSeed, and a seed error
    // must not silently prevent a required repair. The full migration registry
    // remains an explicit operator action (`npm run migrate`).
    if (hostedBackgroundEnabled) {
      try {
        const { getDb } = await import("@/lib/mongodb");
        const { runRequiredStartupMigrations } = await import("@/lib/migrations/startupMigrations");
        const summary = await runRequiredStartupMigrations(await getDb());
        logger.info("startup-migrations", "Required migrations checked", {
          ran: summary.ranIds,
          skipped: summary.skippedIds,
        });
        for (const id of summary.ranIds) {
          for (const note of summary.results[id]?.notes ?? []) {
            logger.info("startup-migrations", note, { id });
          }
        }
        globalThis.__ahdStartupMigrationsReady = true;
        logBootHeap("after required startup migrations");
      } catch (err) {
        logger.error("startup-migrations", "Required migrations failed", err);
        // A required repair failing is not a healthy deployment. Refuse to
        // start cron and serve a world with a known inconsistent market.
        throw err;
      }
    }

    if (hostedBackgroundEnabled) {
      try {
        const { getDb } = await import("@/lib/mongodb");
        const { checkPersistedSectorTypes } =
          await import("@/lib/corporations/checkPersistedSectorTypes");
        await checkPersistedSectorTypes(await getDb());
      } catch (err) {
        logger.error("sector-types", "Startup check failed", err);
      }
    }

    // Standalone singleplayer MongoDB does not support transactions. Avoid two
    // server-selection waits before the first status response by keeping this
    // hosted deployment check out of local startup entirely.
    if (hostedBackgroundEnabled) {
      try {
        const { assertTransactionSupportAtBoot } = await import("@/lib/db/transactionSupport");
        await assertTransactionSupportAtBoot();
        logBootHeap("after transaction-support check");
      } catch (err) {
        logger.warn("db", "Transaction support check failed", {
          error: err instanceof Error ? err.message : err,
        });
      }
    }

    // Run cron in this process unless a dedicated worker owns the schedule.
    // A dedicated worker lets turns continue during web service redeploys.
    if (shouldRunCronInWebProcess(process.env))
      try {
        const { initializeCronJobs } = await import("@/lib/cron");
        logBootHeap("after cron module import");
        await initializeCronJobs();
        logBootHeap("after initializeCronJobs");
      } catch (err) {
        logger.error("cron", "Failed to initialize cron jobs", err);
      }

    // Follows the central account's email and password changes. Inert unless
    // AHD_ACCOUNT_FIELDS_MODE=central; runs here because only web reaches the bridge.
    if (hostedBackgroundEnabled)
      try {
        const { startAccountFieldsConsumer } = await import("@/lib/auth/accountFields/consumer");
        startAccountFieldsConsumer();
      } catch (err) {
        logger.error("account-fields", "Failed to start consumer", err);
      }

    // Stop cron and release the turn lock on SIGTERM/SIGINT so recovery can start promptly.
    try {
      const { installGracefulShutdown } = await import("@/lib/turn/shutdownHandler");
      installGracefulShutdown();
      logBootHeap("after installGracefulShutdown");
    } catch (err) {
      logger.error("shutdown", "Failed to install graceful shutdown handler", err);
    }

    const mode =
      process.env.SINGLEPLAYER === "1"
        ? "singleplayer"
        : hostedBackgroundEnabled
          ? "hosted"
          : "local";
    const { heapUsed, rss } = memoryUsage();
    logger.info("boot", "Node runtime registered", {
      mode,
      heapUsedMB: Math.round(heapUsed / 1_000_000),
      rssMB: Math.round(rss / 1_000_000),
      elapsedMs: Math.round(performance.now() - startedAt),
    });
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

// Automatically captures all unhandled server-side request errors
export const onRequestError = Sentry.captureRequestError;
