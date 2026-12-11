import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alertOps } from "@/lib/observability/alertOps";
import { logger } from "@/lib/observability/logger";
import { readStorageHealth, type StorageHealth } from "@/lib/observability/storageHealth";
import { isR2ArchiveEnabled } from "@/lib/r2";
import { runDailyRetention } from "./dailyRetention";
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
    expect(runRetention).toHaveBeenCalledWith({ dryRun: true, compact: false });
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
  await runDailyRetention();
  expect(runRetention).toHaveBeenCalledWith({ dryRun: false, compact: true });
  expect(alertOps).toHaveBeenCalledExactlyOnceWith("Mongo disk free: 10 MiB", {
    level: "fatal",
    tags: { component: "cron", job: "storage-digest" },
  });
});
