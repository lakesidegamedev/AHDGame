import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeCronJobs } from "@/lib/cron";
import { getDb } from "@/lib/mongodb";
import { startTurnRequestPolling } from "@/lib/turn/turnWorkerHandoff";
import { main } from "./turn-worker";

vi.mock("@/lib/cron", () => ({ initializeCronJobs: vi.fn(), stopCronJobs: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/turnSystem", () => ({ processTurn: vi.fn(), releaseLocalProcessingLock: vi.fn() }));
vi.mock("@/lib/turn/turnWorkerHandoff", () => ({
  markTurnWorkerProcess: vi.fn(),
  startTurnRequestPolling: vi.fn(),
}));
vi.mock("../sentry.server.config", () => ({}));
vi.mock("@/lib/observability/crashCapture", () => ({ installCrashCapture: vi.fn() }));
vi.mock("@/lib/observability/heapWatchdog", () => ({ startHeapWatchdog: vi.fn() }));

describe("turn worker startup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_OWNER", "worker");
    vi.stubEnv("SINGLEPLAYER", "");
    vi.stubEnv("DISABLE_DEV_BACKGROUND", "");
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:1/synthetic");
    vi.stubEnv("MONGO_URL", "");
    vi.stubEnv("AUTH_SECRET", "valid-test-only-signing-secret");
    vi.stubEnv("MONGODB_SOCKET_TIMEOUT_MS", "");
    vi.stubEnv("SENTRY_RELEASE", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["SINGLEPLAYER", "DISABLE_DEV_BACKGROUND"])(
    "stops before startup work when %s is set",
    async (flag) => {
      vi.stubEnv(flag, "1");
      await expect(main()).rejects.toThrow("hosted background services are disabled");
      expect(initializeCronJobs).not.toHaveBeenCalled();
      expect(getDb).not.toHaveBeenCalled();
      expect(startTurnRequestPolling).not.toHaveBeenCalled();
    }
  );

  it.each(["MONGODB_URI", "AUTH_SECRET"])(
    "rejects incomplete production settings: %s",
    async (key) => {
      vi.stubEnv(key, "");
      await expect(main()).rejects.toThrow(`Invalid multiplayer startup configuration: ${key}`);
      expect(initializeCronJobs).not.toHaveBeenCalled();
      expect(getDb).not.toHaveBeenCalled();
      expect(startTurnRequestPolling).not.toHaveBeenCalled();
    }
  );

  it("does not open handoff state or poll when cron initialization declines", async () => {
    vi.mocked(initializeCronJobs).mockResolvedValue(false);
    await expect(main()).rejects.toThrow("Cron initialization declined");
    expect(initializeCronJobs).toHaveBeenCalledOnce();
    expect(getDb).not.toHaveBeenCalled();
    expect(startTurnRequestPolling).not.toHaveBeenCalled();
  });
});
