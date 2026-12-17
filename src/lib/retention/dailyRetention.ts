import { runtimeConfig } from "@/lib/config/runtime";
import { getDb } from "@/lib/mongodb";
import { alertOps } from "@/lib/observability/alertOps";
import { logger } from "@/lib/observability/logger";
import { readStorageHealth } from "@/lib/observability/storageHealth";
import { isR2ArchiveEnabled } from "@/lib/r2";
import { runRetention } from "./retention";
import { cleanActionArchiveObjects } from "./actionArchiveCleanup";

export async function runDailyRetention(): Promise<void> {
  const enabled = runtimeConfig.retentionEnabled();
  const archiveReady = isR2ArchiveEnabled();
  const production = runtimeConfig.nodeEnv() === "production" && !runtimeConfig.singleplayer();
  const dryRun = !enabled || !archiveReady;
  if (production && dryRun) {
    const message = enabled
      ? "Retention is running in dry-run mode. Configure the dedicated private R2 retention bucket and credentials."
      : "Retention is disabled. Set RETENTION_ENABLED=1 after verifying the archive destination.";
    const tags = {
      component: "cron",
      job: "retention",
      event: enabled ? "retention_archive_unavailable" : "retention_disabled",
    };
    logger.warn("Cron", message, tags);
    alertOps(message, { level: "fatal", tags });
  }

  let retentionFailure: Error | undefined;
  try {
    const summary = await runRetention({ dryRun });
    const failures: Error[] = [];
    for (const result of summary.results) {
      if (result.error === undefined) continue;
      const error = new Error(`${result.collection}: ${result.error}`);
      failures.push(error);
      logger.error("Cron", "History retention pass failed", error, {
        job: "retention",
        collection: result.collection,
        archivedCount: result.archivedCount,
        deletedCount: result.deletedCount,
      });
    }
    if (failures.length) {
      throw new AggregateError(failures, failures.map((error) => error.message).join("\n"));
    }
    logger.info("Cron", "Retention pass completed", {
      dryRun,
      turn: summary.currentTurn,
      totalArchived: summary.results.reduce((sum, row) => sum + (row.archivedCount ?? 0), 0),
      totalDeleted: summary.results.reduce((sum, row) => sum + (row.deletedCount ?? 0), 0),
      reclaimedActionLogBytes:
        summary.results.find((row) => row.collection === "actionLogs")?.reclaimedBytes ?? 0,
    });
  } catch (error) {
    retentionFailure = error instanceof Error ? error : new Error(String(error));
    logger.error("Cron", "Retention pass failed", error, { job: "retention" });
  }

  if (!dryRun && !runtimeConfig.singleplayer()) {
    try {
      const removed = await cleanActionArchiveObjects(await getDb());
      if (removed > 0) logger.info("Cron", "Unreferenced action archives removed", { removed });
    } catch (error) {
      logger.error("Cron", "Action archive cleanup failed", error, { job: "retention" });
    }
  }

  try {
    const storage = await readStorageHealth(await getDb());
    logger.info("Cron", "Daily database storage digest", storage);
    const overLimit = storage.collections.filter((row) => row.overCount || row.overStorage);
    if (production && (storage.mongoDisk.lowSpace || overLimit.length > 0)) {
      const details = overLimit.map(
        (row) =>
          `${row.name}: ${row.documentCount ?? "unknown"} documents, ${Math.round(row.storageMb ?? 0)} MiB`
      );
      if (storage.mongoDisk.lowSpace && storage.mongoDisk.freeMb !== null) {
        details.unshift(`Mongo disk free: ${Math.round(storage.mongoDisk.freeMb)} MiB`);
      }
      alertOps(details.join("\n"), {
        level: "fatal",
        tags: { component: "cron", job: "storage-digest" },
      });
    }
  } catch (error) {
    logger.error("Cron", "Storage digest failed", error, { job: "storage-digest" });
  }

  if (retentionFailure) throw retentionFailure;
}
