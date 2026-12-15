import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "./turn-worker";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  preflight: vi.fn(),
  initializeCronJobs: vi.fn().mockResolvedValue(false),
  installCrashCapture: vi.fn(),
  startHeapWatchdog: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/config/preflight", () => ({ runStartupPreflight: mocks.preflight }));
vi.mock("@/lib/cron", () => ({
  initializeCronJobs: mocks.initializeCronJobs,
  stopCronJobs: vi.fn(),
}));
vi.mock("../sentry.server.config", () => ({}));
vi.mock("@/lib/observability/crashCapture", () => ({
  installCrashCapture: mocks.installCrashCapture,
}));
vi.mock("@/lib/observability/heapWatchdog", () => ({ startHeapWatchdog: mocks.startHeapWatchdog }));

describe("dedicated turn worker startup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_OWNER", "worker");
    vi.stubEnv("SINGLEPLAYER", undefined);
    vi.stubEnv("DISABLE_DEV_BACKGROUND", undefined);
    vi.stubEnv("MONGODB_SOCKET_TIMEOUT_MS", undefined);
    vi.stubEnv("AHD_TURN_WORKER_PROCESS", undefined);
    vi.stubEnv("SENTRY_RELEASE", undefined);
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each(["SINGLEPLAYER", "DISABLE_DEV_BACKGROUND"])(
    "skips all startup work when %s is enabled",
    async (flag) => {
      vi.stubEnv(flag, "1");

      await main();

      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(mocks.preflight).not.toHaveBeenCalled();
      expect(mocks.initializeCronJobs).not.toHaveBeenCalled();
      expect(mocks.installCrashCapture).not.toHaveBeenCalled();
      expect(mocks.startHeapWatchdog).not.toHaveBeenCalled();
      expect(process.env.AHD_TURN_WORKER_PROCESS).toBeUndefined();
    }
  );

  it("exits before database checks and scheduling handoffs when cron declines", async () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    try {
      await main();

      expect(mocks.initializeCronJobs).toHaveBeenCalledOnce();
      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(interval).not.toHaveBeenCalled();
    } finally {
      interval.mockRestore();
    }
  });
});
