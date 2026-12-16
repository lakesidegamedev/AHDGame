import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alertOps } from "@/lib/observability/alertOps";
import { logger } from "@/lib/observability/logger";
import { readStorageHealth, type StorageHealth } from "@/lib/observability/storageHealth";
import { isR2ArchiveEnabled } from "@/lib/r2";
import { runDailyRetention } from "./dailyRetention";
import { RetentionMode } from "./policy";
import { runRetention } from "./retention";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/observability/alertOps", () => ({ alertOps: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/observability/storageHealth", () => ({ readStorageHealth: vi.fn() }));
vi.mock("@/lib/r2", () => ({ isR2ArchiveEnabled: vi.fn() }));
vi.mock("./actionArchiveCleanup", () => ({ cleanActionArchiveObjects: vi.fn() }));
vi.mock("./retention", () => ({ runRetention: vi.fn() }));

const health: StorageHealth = {
  limits: { collectionCount: 100, collectionStorageMb: 10, mongoFreeDiskMb: 20 },
  inventoryAvailable: true,
  collections: [],
  mongoDisk: { totalMb: 100, usedMb: 30, freeMb: 70, lowSpace: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SINGLEPLAYER", "0");
  vi.mocked(isR2ArchiveEnabled).mockReturnValue(true);
  vi.mocked(runRetention).mockResolvedValue({
    dryRun: true,
    currentTurn: 3000,
    r2Enabled: true,
    results: [],
  });
  vi.mocked(readStorageHealth).mockResolvedValue(health);
});

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["true", true, "retention_disabled"],
  ["1", false, "retention_archive_unavailable"],
])(
  "warns once and dry-runs with retention setting %s and destination %s",
  async (setting, ready, event) => {
    vi.stubEnv("RETENTION_ENABLED", setting);
    vi.mocked(isR2ArchiveEnabled).mockReturnValue(ready);
    await runDailyRetention();
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(alertOps).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      level: "fatal",
      tags: { component: "cron", job: "retention", event },
    });
    expect(runRetention).toHaveBeenCalledWith({ dryRun: true });
    expect(logger.info).toHaveBeenCalledWith("Cron", "Daily database storage digest", health);
  }
);

it("still reports storage pressure after the retention pass fails", async () => {
  vi.stubEnv("RETENTION_ENABLED", "1");
  vi.mocked(runRetention).mockRejectedValue(new Error("synthetic outage"));
  vi.mocked(readStorageHealth).mockResolvedValue({
    ...health,
    mongoDisk: { totalMb: 100, usedMb: 90, freeMb: 10, lowSpace: true },
  });
  await expect(runDailyRetention()).rejects.toThrow("synthetic outage");
  expect(runRetention).toHaveBeenCalledWith({ dryRun: false });
  expect(alertOps).toHaveBeenCalledExactlyOnceWith("Mongo disk free: 10 MiB", {
    level: "fatal",
    tags: { component: "cron", job: "storage-digest" },
  });
});

it("fails the daily job on a partial downsample without suppressing the storage digest", async () => {
  vi.stubEnv("RETENTION_ENABLED", "1");
  vi.mocked(runRetention).mockResolvedValue({
    dryRun: false,
    currentTurn: 3000,
    r2Enabled: true,
    results: [
      {
        collection: "indexFundSnapshots",
        mode: RetentionMode.DOWNSAMPLE,
        cutoff: 2928,
        matchCount: 3,
        guardProtectedCount: 0,
        wouldArchive: 3,
        wouldKeep: 1,
        wouldDelete: 2,
        archivedCount: 2,
        deletedCount: 1,
        error: "archive verification interrupted",
      },
    ],
  });

  await expect(runDailyRetention()).rejects.toThrow(
    "indexFundSnapshots: archive verification interrupted"
  );
  expect(logger.error).toHaveBeenCalledWith(
    "Cron",
    "History retention pass failed",
    expect.any(Error),
    expect.objectContaining({ collection: "indexFundSnapshots", archivedCount: 2, deletedCount: 1 })
  );
  expect(logger.info).toHaveBeenCalledExactlyOnceWith(
    "Cron",
    "Daily database storage digest",
    health
  );
});
