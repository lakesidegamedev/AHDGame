import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterEach,
  type MockInstance,
} from "vitest";
import type { logger } from "@/lib/observability/logger";

vi.mock("@/lib/api/requireAdmin", () => ({
  requireAdmin: vi.fn().mockResolvedValue({ ok: true }),
}));

// Mock node-cron
vi.mock("node-cron", () => ({
  default: {
    createTask: vi.fn(),
  },
  createTask: vi.fn(),
}));

// Mock turnSystem
vi.mock("./turnSystem", () => ({
  processTurn: vi.fn(),
  getGameState: vi.fn(),
  initializeGameState: vi.fn(),
}));

// Mock backupFireGuard
vi.mock("./cron/backupFireGuard", () => ({
  shouldFireBackupTurn: vi.fn(),
}));

vi.mock("@/lib/ops/backupStatus", () => ({ checkBackupStatus: vi.fn() }));

const { mockRunShareFillRecoveryPass, mockRunPatreonReconcile, mockGetDb } = vi.hoisted(() => ({
  mockRunShareFillRecoveryPass: vi.fn(),
  mockRunPatreonReconcile: vi.fn(),
  mockGetDb: vi.fn(),
}));

// Mock the share-fill recovery driver so sweep tests observe scheduling and
// gating without running real recovery. The specifier must match cron.ts.
vi.mock("@/lib/corporations/commands/shareTrading/shareFillAudit", () => ({
  runShareFillRecoveryPass: mockRunShareFillRecoveryPass,
}));

vi.mock("@/lib/patreon/reconcile", () => ({
  runPatreonReconcile: mockRunPatreonReconcile,
}));

const { mockRunMarketTick, mockRunHalfHourTick, mockRunNppSubhourTick, mockTrackCheckpoint } =
  vi.hoisted(() => ({
    mockRunMarketTick: vi.fn(),
    mockRunHalfHourTick: vi.fn(),
    mockRunNppSubhourTick: vi.fn(),
    mockTrackCheckpoint: vi.fn((_kind: string, run: () => unknown) => run()),
  }));
// Tick bodies (lock handling, pricing) are tested in their own modules.
vi.mock("@/lib/turn/subhour/marketTick", () => ({ runMarketTick: mockRunMarketTick }));
vi.mock("@/lib/turn/subhour/halfHourTick", () => ({ runHalfHourTick: mockRunHalfHourTick }));
vi.mock("@/lib/turn/subhour/nppSubhourTick", () => ({ runNppSubhourTick: mockRunNppSubhourTick }));
vi.mock("@/lib/turn/subhour/checkpointTelemetry", () => ({ trackCheckpoint: mockTrackCheckpoint }));

// Mock mongodb: the recovery sweep calls getDb() when idle. Other callbacks
// that reach the real getDb do so inside their own try/catch, so a stubbed
// handle cannot break their assertions.
vi.mock("@/lib/mongodb", () => ({
  getDb: mockGetDb,
}));

const { mockAbandon, mockAlertOps } = vi.hoisted(() => ({
  mockAbandon: vi.fn(),
  mockAlertOps: vi.fn(),
}));
vi.mock("@/lib/db/repositories/gameState", () => ({
  gameStateCollection: () => ({ updateOne: mockAbandon }),
}));
vi.mock("@/lib/observability/alertOps", () => ({ alertOps: mockAlertOps }));

const mockSetSentryTag = vi.hoisted(() => vi.fn());

// Mock @sentry/nextjs — withMonitor must forward to the wrapped fn so cron logic still runs.
vi.mock("@sentry/nextjs", () => ({
  withMonitor: vi.fn((_slug: string, fn: () => unknown | Promise<unknown>) => fn()),
  flush: vi.fn(async () => true),
  withScope: vi.fn((fn: (scope: { setTag: typeof mockSetSentryTag }) => void) =>
    fn({ setTag: mockSetSentryTag })
  ),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

/** Cron expressions, so tests can select a callback by what it schedules
 * rather than by the order it happens to be registered in. */
const STOCK_EXCHANGE_SCHEDULE = "15,45 * * * *";
const STUCK_LOCK_SWEEP_SCHEDULE = "*/5 * * * *";

describe("cron jobs", () => {
  let mockSchedule: ReturnType<typeof vi.fn>;
  let mockProcessTurn: ReturnType<typeof vi.fn>;
  let mockGetGameState: ReturnType<typeof vi.fn>;
  let mockInitializeGameState: ReturnType<typeof vi.fn>;
  let mockShouldFireBackupTurn: ReturnType<typeof vi.fn>;
  let infoSpy: MockInstance<typeof logger.info>;
  let errorSpy: MockInstance<typeof logger.error>;

  // Module loading has its own setup budget; cron callback assertions keep their timeout.
  beforeAll(async () => {
    await import("./cron");
  }, 120_000);

  beforeEach(async () => {
    const cron = await import("node-cron");
    const turnSystem = await import("./turnSystem");
    const backupFireGuard = await import("./cron/backupFireGuard");
    mockSchedule = vi.mocked(cron.createTask);
    mockProcessTurn = vi.mocked(turnSystem.processTurn);
    mockGetGameState = vi.mocked(turnSystem.getGameState);
    mockInitializeGameState = vi.mocked(turnSystem.initializeGameState);
    mockShouldFireBackupTurn = vi.mocked(backupFireGuard.shouldFireBackupTurn);
    const { logger } = await import("@/lib/observability/logger");
    infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
    errorSpy = vi.spyOn(logger, "error");
    vi.clearAllMocks();
    mockSchedule.mockReset();
    mockInitializeGameState.mockReset().mockResolvedValue(undefined);
    mockGetGameState.mockReset();
    mockRunShareFillRecoveryPass.mockResolvedValue({
      status: "completed",
      examined: 0,
      recovered: 0,
      alreadyComplete: 0,
      settledFailed: 0,
      leftInProgress: 0,
      incomplete: 0,
    });
    mockGetDb.mockResolvedValue({});
    mockAbandon.mockResolvedValue({ modifiedCount: 1 });
    mockRunPatreonReconcile.mockResolvedValue({
      dryRun: false,
      counts: {
        patreonMembers: 2,
        activePaidPatrons: 1,
        ahdSupporters: 1,
        toGrant: 1,
        toDerole: 0,
        unmatchedActivePatrons: 0,
        unmatchedAhdSupporters: 0,
        expired: 0,
      },
    });
    // Load the dependency graph before the timed lifecycle assertions.
    await import("./cron");
  });

  /** The callback registered for `expression`. Throws rather than returning
   * undefined so a renamed/removed schedule fails loudly instead of as an
   * inscrutable "callback is not a function". */
  function findScheduledCallback(expression: string): () => Promise<void> {
    const call = mockSchedule.mock.calls.find((args: unknown[]) => args[0] === expression);
    if (!call) {
      const registered = mockSchedule.mock.calls.map((args: unknown[]) => args[0]);
      throw new Error(
        `No cron scheduled for "${expression}". Registered: ${JSON.stringify(registered)}`
      );
    }
    return call[1] as () => Promise<void>;
  }

  afterEach(() => {
    infoSpy.mockRestore();
    errorSpy.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  describe("initializeCronJobs", () => {
    it("logs the registered UTC time for daily history retention", async () => {
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);
      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      expect(mockSchedule).toHaveBeenCalledWith("42 4 * * *", expect.any(Function), {
        timezone: "UTC",
        noOverlap: true,
      });
      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        "History retention scheduled",
        expect.objectContaining({ at: "04:42 UTC" })
      );
    });

    it("awaits the production backup status check and handles a rejected check", async () => {
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("AHD_TURN_WORKER_PROCESS", "1");
      vi.stubEnv("SINGLEPLAYER", undefined);
      vi.stubEnv("NODE_ENV", "production");
      const { checkBackupStatus } = await import("@/lib/ops/backupStatus");
      const check = Promise.withResolvers<void>();
      vi.mocked(checkBackupStatus).mockReturnValueOnce(check.promise);
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);
      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = findScheduledCallback("0 13 * * *");
      const finished = vi.fn();
      const running = Promise.resolve(callback()).then(finished);
      await Promise.resolve();
      expect(checkBackupStatus).toHaveBeenCalledOnce();
      expect(finished).not.toHaveBeenCalled();
      check.resolve();
      await running;
      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        "Backup status check finished",
        expect.objectContaining({ durationMs: expect.any(Number) })
      );

      vi.mocked(checkBackupStatus).mockRejectedValueOnce(new Error("Backup check failed"));
      await expect(callback()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith("Cron", "Backup status check failed", undefined, {
        job: "backupStatus",
      });
    });

    it("declines hosted worker startup before initializing game state when disabled", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("AHD_TURN_WORKER_PROCESS", "1");
      vi.stubEnv("DISABLE_DEV_BACKGROUND", "1");

      const { initializeCronJobs } = await import("./cron");
      expect(await initializeCronJobs()).toBe(false);
      expect(mockInitializeGameState).not.toHaveBeenCalled();
      expect(mockSchedule).not.toHaveBeenCalled();
    });

    it("does not reconcile production supporters from an unconfigured sandbox worker", async () => {
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("SENTRY_ENVIRONMENT", "sandbox");
      vi.stubEnv("PATREON_CREATOR_TOKEN", undefined);
      const { initializeCronJobs, PATREON_RECONCILIATION_SCHEDULE } = await import("./cron");
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);
      await initializeCronJobs();
      expect(
        mockSchedule.mock.calls.some(([schedule]) => schedule === PATREON_RECONCILIATION_SCHEDULE)
      ).toBe(false);
    });

    it("does not schedule Patreon reconciliation on a world worker without a creator token", async () => {
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("SENTRY_ENVIRONMENT", "world");
      vi.stubEnv("PATREON_CREATOR_TOKEN", undefined);
      const { initializeCronJobs, PATREON_RECONCILIATION_SCHEDULE } = await import("./cron");
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);
      await initializeCronJobs();
      expect(
        mockSchedule.mock.calls.some(([schedule]) => schedule === PATREON_RECONCILIATION_SCHEDULE)
      ).toBe(false);
    });

    it("runs Patreon reconciliation in apply mode from the hosted worker schedule", async () => {
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("AHD_TURN_WORKER_PROCESS", "1");
      vi.stubEnv("SINGLEPLAYER", undefined);
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("PATREON_CREATOR_TOKEN", "test-creator-token");
      const { initializeCronJobs, PATREON_RECONCILIATION_SCHEDULE } = await import("./cron");
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      await initializeCronJobs();
      await findScheduledCallback(PATREON_RECONCILIATION_SCHEDULE)();

      expect(mockRunPatreonReconcile).toHaveBeenCalledWith(expect.anything(), true);
      const registration = mockSchedule.mock.calls.find(
        ([schedule]) => schedule === PATREON_RECONCILIATION_SCHEDULE
      );
      expect(registration?.[2]).toMatchObject({ timezone: "UTC" });
    });

    it.each(["web", "none"])(
      "does not schedule Patreon reconciliation with cron owner %s",
      async (owner) => {
        vi.stubEnv("CRON_OWNER", owner);
        vi.stubEnv("SINGLEPLAYER", undefined);
        vi.stubEnv("NODE_ENV", "production");
        mockInitializeGameState.mockResolvedValue(undefined);
        mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
        mockSchedule.mockReturnValue({
          start: vi.fn(),
          destroy: vi.fn(),
          getStatus: vi.fn(),
        } as any);

        const { initializeCronJobs, PATREON_RECONCILIATION_SCHEDULE } = await import("./cron");
        await initializeCronJobs();

        expect(
          mockSchedule.mock.calls.some(([schedule]) => schedule === PATREON_RECONCILIATION_SCHEDULE)
        ).toBe(false);
      }
    );

    it("rejects an unset production owner before scheduling", async () => {
      vi.stubEnv("CRON_OWNER", undefined);
      vi.stubEnv("SINGLEPLAYER", undefined);
      vi.stubEnv("NODE_ENV", "production");
      const { initializeCronJobs } = await import("./cron");
      await expect(initializeCronJobs()).rejects.toThrow("CRON_OWNER");
      expect(mockSchedule).not.toHaveBeenCalled();
    });

    it("does not schedule Patreon reconciliation in singleplayer even if marked worker", async () => {
      const { initializeCronJobs, PATREON_RECONCILIATION_SCHEDULE } = await import("./cron");
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("SINGLEPLAYER", "1");
      vi.stubEnv("NODE_ENV", "production");
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      await initializeCronJobs();

      expect(
        mockSchedule.mock.calls.some(([schedule]) => schedule === PATREON_RECONCILIATION_SCHEDULE)
      ).toBe(false);
    });

    it("does not schedule Patreon reconciliation from a development worker process", async () => {
      const { initializeCronJobs, PATREON_RECONCILIATION_SCHEDULE } = await import("./cron");
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("SINGLEPLAYER", undefined);
      vi.stubEnv("NODE_ENV", "development");
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      await initializeCronJobs();

      expect(
        mockSchedule.mock.calls.some(([schedule]) => schedule === PATREON_RECONCILIATION_SCHEDULE)
      ).toBe(false);
    });

    it("initializes game state before scheduling cron", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockSchedule.mockReturnValue({
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      } as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      expect(mockInitializeGameState).toHaveBeenCalled();
      expect(mockSchedule).toHaveBeenCalled();
    });

    it("schedules cron job at the top of every hour", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      expect(mockSchedule).toHaveBeenCalledWith(
        "0 * * * *", // At minute 0 of every hour
        expect.any(Function),
        {
          timezone: "UTC",
        }
      );
    });

    it("schedules backup cron job at :30 in normal mode", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        fastMode: false,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      expect(mockSchedule).toHaveBeenCalledWith("30 * * * *", expect.any(Function), {
        timezone: "UTC",
      });
    });

    it("stops existing cron jobs before creating new ones", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      expect(await initializeCronJobs()).toBe(true);
      const taskCount = mockSchedule.mock.calls.length;
      expect(await initializeCronJobs()).toBe(true);

      expect(mockCronJob.destroy).toHaveBeenCalledTimes(taskCount);
      expect(mockSchedule).toHaveBeenCalledTimes(taskCount * 2);
    });

    it("serializes concurrent initialization and retires every earlier callback", async () => {
      const readingState = Promise.withResolvers<void>();
      const state = Promise.withResolvers<{ currentTurn: number; isActive: boolean }>();
      mockGetGameState
        .mockImplementationOnce(() => {
          readingState.resolve();
          return state.promise;
        })
        .mockResolvedValue({ currentTurn: 1, isActive: true, fastMode: true });
      const handles: Array<{ start: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> =
        [];
      mockSchedule.mockImplementation(() => {
        const handle = { start: vi.fn(), destroy: vi.fn() };
        handles.push(handle);
        return handle;
      });

      const { getCronStatus, initializeCronJobs } = await import("./cron");
      const first = initializeCronJobs();
      const second = initializeCronJobs();
      await readingState.promise;

      expect(mockInitializeGameState).toHaveBeenCalledTimes(1);
      expect(mockSchedule).not.toHaveBeenCalled();
      expect(getCronStatus().running).toBe(false);

      state.resolve({ currentTurn: 1, isActive: true });
      await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      const firstCount = handles.length / 2;
      expect(firstCount).toBeGreaterThan(0);
      for (const handle of handles.slice(0, firstCount)) {
        expect(handle.start).toHaveBeenCalledTimes(1);
        expect(handle.destroy).toHaveBeenCalledTimes(1);
      }
      for (const handle of handles.slice(firstCount)) {
        expect(handle.start).toHaveBeenCalledTimes(1);
        expect(handle.destroy).not.toHaveBeenCalled();
      }
      expect(mockSchedule.mock.calls[0][0]).toBe("0 * * * *");
      expect(mockSchedule.mock.calls[firstCount][0]).toBe("0,30 * * * *");
      await findScheduledCallback("0 * * * *")();
      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("leaves the installed schedule intact when a restart cannot read game state", async () => {
      mockGetGameState.mockResolvedValueOnce({ currentTurn: 1, isActive: true });
      mockGetGameState.mockResolvedValueOnce(null);
      const handle = { start: vi.fn(), destroy: vi.fn() };
      mockSchedule.mockReturnValue(handle);
      const { getCronStatus, initializeCronJobs, restartCronWithSchedule } = await import("./cron");

      await initializeCronJobs();
      mockSchedule.mockClear();
      await expect(restartCronWithSchedule()).rejects.toThrow("Game state unavailable");
      expect(mockSchedule).not.toHaveBeenCalled();
      expect(handle.destroy).not.toHaveBeenCalled();
      expect(getCronStatus().running).toBe(true);
    });

    it("rejects a failed initialization before registering any jobs", async () => {
      vi.stubEnv("NATIVE_PUSH_ENABLED", "true");
      mockInitializeGameState.mockRejectedValueOnce(new Error("Database unavailable"));
      const { getCronStatus, initializeCronJobs } = await import("./cron");

      await expect(initializeCronJobs()).rejects.toThrow("Database unavailable");
      expect(mockSchedule).not.toHaveBeenCalled();
      expect(getCronStatus().running).toBe(false);
    });

    it("rolls back every registered task if starting a task throws and permits a retry", async () => {
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      const first = { start: vi.fn(), destroy: vi.fn() };
      const broken = {
        start: vi.fn(() => {
          throw new Error("Cannot start");
        }),
        destroy: vi.fn(),
      };
      const remaining = { start: vi.fn(), destroy: vi.fn() };
      mockSchedule
        .mockReturnValue(remaining)
        .mockReturnValueOnce(first)
        .mockReturnValueOnce(broken);
      const { getCronStatus, initializeCronJobs } = await import("./cron");

      await expect(initializeCronJobs()).rejects.toThrow("Cannot start");
      expect(first.start).toHaveBeenCalledTimes(1);
      expect(first.destroy).toHaveBeenCalledTimes(1);
      expect(broken.destroy).toHaveBeenCalledTimes(1);
      expect(remaining.destroy).toHaveBeenCalledTimes(mockSchedule.mock.calls.length - 2);
      expect(remaining.start).not.toHaveBeenCalled();
      expect(getCronStatus().running).toBe(false);
      await expect(initializeCronJobs()).resolves.toBe(true);
      expect(getCronStatus().running).toBe(true);
    });

    it("stop fences an await in progress and initialization already queued behind it", async () => {
      const started = Promise.withResolvers<void>();
      const init = Promise.withResolvers<void>();
      mockInitializeGameState.mockImplementationOnce(() => {
        started.resolve();
        return init.promise;
      });
      const { getCronStatus, initializeCronJobs, stopCronJobs } = await import("./cron");
      const initializing = expect(initializeCronJobs()).rejects.toThrow("interrupted by stop");
      const queued = expect(initializeCronJobs()).rejects.toThrow("interrupted by stop");

      await started.promise;
      stopCronJobs();
      init.resolve();
      await Promise.all([initializing, queued]);
      expect(getCronStatus().running).toBe(false);
      expect(mockSchedule).not.toHaveBeenCalled();
    });

    it("uses the hosted admission gate even in development", async () => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("DISABLE_DEV_BACKGROUND", "1");
      const { initializeCronJobs } = await import("./cron");

      await expect(initializeCronJobs()).resolves.toBe(false);
      expect(mockInitializeGameState).not.toHaveBeenCalled();
      expect(mockSchedule).not.toHaveBeenCalled();
    });

    it("logs initialization message", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockSchedule.mockReturnValue({
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      } as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        expect.stringContaining("Cron jobs initialized"),
        expect.objectContaining({ turnSchedule: expect.any(String) })
      );
    });
  });

  describe("admin turn init POST", () => {
    it("initializes game state once when scheduling is enabled", async () => {
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn() });
      const { POST } = await import("@/app/api/admin/turn/init/route");

      const response = await POST();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ success: true, cronScheduled: true });
      expect(mockInitializeGameState).toHaveBeenCalledTimes(1);
    });

    it("initializes game state when the schedule is owned elsewhere", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("CRON_OWNER", "worker");
      vi.stubEnv("AHD_TURN_WORKER_PROCESS", undefined);
      const { POST } = await import("@/app/api/admin/turn/init/route");

      const response = await POST();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ success: true, cronScheduled: false });
      expect(mockInitializeGameState).toHaveBeenCalledTimes(1);
      expect(mockSchedule).not.toHaveBeenCalled();
    });

    it("returns HTTP 500 when a scheduling prerequisite fails", async () => {
      mockGetGameState.mockResolvedValue(null);
      const { POST } = await import("@/app/api/admin/turn/init/route");

      const response = await POST();
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ code: "INTERNAL_ERROR" });
      expect(mockSchedule).not.toHaveBeenCalled();
    });
  });

  describe("primary turn cron callback", () => {
    it("skips turn when game state is not found", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState
        .mockResolvedValueOnce({ currentTurn: 1, isActive: true })
        .mockResolvedValue(null);
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      // Get the callback function passed to schedule
      const callback = mockSchedule.mock.calls[0][1];
      await callback();

      expect(infoSpy).toHaveBeenCalledWith("Cron", expect.stringContaining("Game state not found"));
      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("skips turn when game state is not active", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: false,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1];
      await callback();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        expect.stringContaining("Turn system is not active")
      );
      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("skips turn when a turn is already in progress with a fresh heartbeat", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        isProcessing: true,
        processingHeartbeatAt: new Date(),
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1];
      await callback();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        "Turn processing skipped; turn already in progress",
        { source: "primary", outcome: "skipped", reason: "lock" }
      );
      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("falls through to processTurn when isProcessing is true but the lock heartbeat is stale", async () => {
      // Regression: 2026-05-24 sandbox-staging cron silence. A container died
      // mid-turn leaving isProcessing=true in the DB. The restarted container's
      // cron fired on schedule but skipped every tick on the raw isProcessing
      // check, never giving processTurn's stale-lock takeover (findOneAndUpdate
      // with $or staleness clauses) a chance to recover. The callback must let
      // stale locks fall through so processTurn can repossess them.
      mockInitializeGameState.mockResolvedValue(undefined);
      const staleHeartbeat = new Date(Date.now() - 25 * 60 * 1000); // > TURN_LOCK_STALE_MS (20min)
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        isProcessing: true,
        processingHeartbeatAt: staleHeartbeat,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({} as any);
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as () => Promise<void>;
      await callback();

      expect(mockProcessTurn).toHaveBeenCalled();
    });

    it("falls through to processTurn when isProcessing is true but the lock has no heartbeat and updatedAt is stale", async () => {
      // Covers the legacy/pre-heartbeat crash case: container died before
      // writing its first heartbeat, leaving only the original updatedAt.
      // getProcessingLockState falls back to updatedAt, and if that's older
      // than TURN_LOCK_STALE_MS the lock must be eligible for takeover.
      mockInitializeGameState.mockResolvedValue(undefined);
      const staleUpdatedAt = new Date(Date.now() - 25 * 60 * 1000);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        isProcessing: true,
        updatedAt: staleUpdatedAt,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({} as any);
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as () => Promise<void>;
      await callback();

      expect(mockProcessTurn).toHaveBeenCalled();
    });

    it("logs a tick-fired line BEFORE entering Sentry.withMonitor", async () => {
      // Diagnostic for the 'silent cron with live container' pattern: only the
      // turn cron uses withMonitor. If withMonitor hangs (e.g., Sentry transport
      // queue stuck) the cron callback never completes. Logging tick-fired
      // outside the withMonitor wrap proves whether the cron scheduler itself
      // is firing or not.
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({ success: true, turn: 2 } as any);
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as () => Promise<void>;
      await callback();

      const tickFiredLog = infoSpy.mock.calls.findIndex(([, message]) => message === "tick fired");
      const turnCheckLog = infoSpy.mock.calls.findIndex(
        ([, message]) => message === "Turn check triggered"
      );
      expect(tickFiredLog).toBeGreaterThanOrEqual(0);
      expect(turnCheckLog).toBeGreaterThanOrEqual(0);
      expect(tickFiredLog).toBeLessThan(turnCheckLog); // fired BEFORE entering withMonitor
    });

    it("logs tick-completed with elapsed timing when Sentry.withMonitor returns normally", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({ success: true, turn: 2 } as any);
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as () => Promise<void>;
      await callback();

      expect(infoSpy).toHaveBeenCalledWith("Cron", "tick completed", {
        durationMs: expect.any(Number),
        outcome: "advanced",
      });
    });

    it("gives the turn monitor 30 minutes and keeps the 5 minute check-in margin", async () => {
      // Slow turns (up to 21 minutes observed) plus post-commit reporting must
      // finish inside maxRuntime, while still flagging a hung turn before the
      // next hourly tick.
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: false,
        pausedAt: new Date(),
        nextScheduledTurn: new Date(Date.now() + 60 * 60 * 1000),
        lastProcessed: new Date(),
      });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      const Sentry = await import("@sentry/nextjs");
      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as () => Promise<void>;
      await callback();

      expect(vi.mocked(Sentry.withMonitor)).toHaveBeenCalled();
      const [, , monitorConfig] = vi.mocked(Sentry.withMonitor).mock.calls[0] as unknown as [
        string,
        () => Promise<unknown>,
        { maxRuntime?: number; checkinMargin?: number },
      ];
      expect(monitorConfig.maxRuntime).toBe(30);
      expect(monitorConfig.checkinMargin).toBe(5);
    });

    it("flushes the closing check-in before logging tick completed", async () => {
      // Regression: a worker replaced right after a turn (deploy swap) lost
      // the fire-and-forget ok check-in, so Sentry flagged a false timeout for
      // a turn that had finished cleanly. The tick must wait for the flush.
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({ success: true, turn: 2 } as any);
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      const Sentry = await import("@sentry/nextjs");
      let releaseFlush: (flushed: boolean) => void = () => {};
      vi.mocked(Sentry.flush).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            releaseFlush = resolve;
          })
      );

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as () => Promise<void>;
      const pending = callback();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(vi.mocked(Sentry.flush)).toHaveBeenCalledWith(2000);
      expect(
        infoSpy.mock.calls.some(([, message]) => message === "tick completed")
      ).toBe(false);

      releaseFlush(true);
      await pending;

      expect(
        infoSpy.mock.calls.some(([, message]) => message === "tick completed")
      ).toBe(true);
    });

    it("logs tick-failed with elapsed timing and does NOT reject the cron callback when Sentry.withMonitor throws", async () => {
      // If withMonitor throws (rather than hangs), the cron callback must not
      // propagate the rejection — that would surface as unhandledRejection and
      // crashCapture would exit the process. Better to catch and log so the
      // schedule keeps firing on the next tick.
      const Sentry = await import("@sentry/nextjs");
      vi.mocked(Sentry.withMonitor).mockImplementationOnce(() => {
        throw new Error("withMonitor blew up");
      });

      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as () => Promise<void>;
      // Must NOT reject — that would crash the process via unhandledRejection.
      await expect(callback()).resolves.toBeUndefined();

      expect(errorSpy).toHaveBeenCalledWith(
        "turnCron",
        "tick failed (withMonitor threw)",
        expect.any(Error),
        { durationMs: expect.any(Number) }
      );

      // Also forwards to Sentry so the alerting path doesn't regress vs. the
      // previous unhandledRejection → crashCapture → exit behavior.
      expect(mockSetSentryTag).toHaveBeenCalledWith("op", "withMonitor");
      expect(vi.mocked(Sentry.captureException)).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          tags: { component: "turnCron" },
        })
      );
    });

    it("processes turn when game state is active", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({
        success: true,
        turn: 2,
        message: "Turn completed",
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1];
      await callback();

      expect(mockProcessTurn).toHaveBeenCalled();
      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        "Turn outcome",
        expect.objectContaining({ source: "primary", outcome: "advanced", turn: 2 })
      );
    });

    it("reports a lock race as a skip and completes the scheduler heartbeat", async () => {
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockProcessTurn.mockResolvedValue({
        success: true,
        turn: 0,
        message: "Skipped: concurrent turn in progress",
      });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback("0 * * * *")();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        "Turn outcome",
        expect.objectContaining({ source: "primary", outcome: "skipped", reason: "lock" })
      );
      expect(infoSpy).toHaveBeenCalledWith("Cron", "tick completed", {
        durationMs: expect.any(Number),
        outcome: "skipped",
      });
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("reports a returned turn failure separately from the scheduler heartbeat", async () => {
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      mockProcessTurn.mockResolvedValue({ success: false, turn: 2, message: "Phase failed" });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await expect(findScheduledCallback("0 * * * *")()).resolves.toBeUndefined();

      expect(errorSpy).toHaveBeenCalledWith(
        "Cron",
        "Turn outcome",
        undefined,
        expect.objectContaining({
          source: "primary",
          outcome: "failed",
          turn: 2,
          message: "Phase failed",
        })
      );
      expect(infoSpy).toHaveBeenCalledWith("Cron", "tick completed", {
        durationMs: expect.any(Number),
        outcome: "failed",
      });
    });

    it("logs error when turn processing fails", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockRejectedValue(new Error("Turn processing failed"));
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as unknown as () => Promise<void>;
      await callback();

      expect(errorSpy).toHaveBeenCalledWith("cron", "Error in turn processing", expect.any(Error), {
        job: "turn",
        source: "primary",
        outcome: "failed",
      });
      expect(infoSpy).toHaveBeenCalledWith("Cron", "tick completed", {
        durationMs: expect.any(Number),
        outcome: "failed",
      });
    });

    it("logs cron trigger with timestamp", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({} as any);
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const callback = mockSchedule.mock.calls[0][1] as unknown as () => Promise<void>;
      await callback();

      const at = infoSpy.mock.calls.find(([, message]) => message === "Turn check triggered")?.[2]
        ?.at;
      expect(typeof at).toBe("string");
      expect(at).toBe(new Date(String(at)).toISOString());
    });

    it("reports a Sentry cron-monitor check-in on every callback fire", async () => {
      // External alerting on cron silence anchors on Sentry's monitor check-ins.
      // The turn callback must invoke Sentry.withMonitor each time it fires so a
      // missed check-in (process dead, container restarted without cron re-init)
      // becomes visible to Sentry's monitor alert.
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockProcessTurn.mockResolvedValue({} as any);
      const mockCronJob = { start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const Sentry = await import("@sentry/nextjs");
      const mockWithMonitor = vi.mocked(Sentry.withMonitor);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      const callback = mockSchedule.mock.calls[0][1] as unknown as () => Promise<void>;
      await callback();

      expect(mockWithMonitor).toHaveBeenCalledTimes(1);
      const [slug, wrappedFn] = mockWithMonitor.mock.calls[0];
      expect(typeof slug).toBe("string");
      expect(slug.startsWith("turn-cron-")).toBe(true);
      expect(typeof wrappedFn).toBe("function");
    });

    it("monitor slug differentiates services within the shared 'production' env", async () => {
      // Multiple services can share AHD_DEPLOYMENT_ENVIRONMENT=production
      // (Sandbox Staging, Main Site). Using environment alone would collapse
      // both deployments onto a single monitor; slug derivation prefers
      // AHD_SERVICE_NAME and produces a Sentry-safe slug.
      const { deriveTurnCronMonitorSlug } = await import("./cron");

      expect(
        deriveTurnCronMonitorSlug({
          AHD_SERVICE_NAME: "Sandbox Staging",
          AHD_DEPLOYMENT_ENVIRONMENT: "production",
        } as unknown as NodeJS.ProcessEnv)
      ).toBe("turn-cron-sandbox-staging");

      expect(
        deriveTurnCronMonitorSlug({
          AHD_SERVICE_NAME: "Main Site",
          AHD_DEPLOYMENT_ENVIRONMENT: "production",
        } as unknown as NodeJS.ProcessEnv)
      ).toBe("turn-cron-main-site");

      // Falls back to env name when service name is absent.
      expect(
        deriveTurnCronMonitorSlug({
          AHD_DEPLOYMENT_ENVIRONMENT: "production",
        } as unknown as NodeJS.ProcessEnv)
      ).toBe("turn-cron-production");

      // Falls back to "local" when neither is set (e.g., local dev).
      expect(deriveTurnCronMonitorSlug({} as NodeJS.ProcessEnv)).toBe("turn-cron-local");
    });

    it("check-in fires even when the turn is skipped (paused / locked)", async () => {
      // We want Sentry to see a check-in whenever the cron callback runs at all,
      // not only when processTurn() runs. Otherwise an admin-paused game would
      // look identical to a dead cron process to the external monitor.
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: false,
        lastProcessed: new Date(),
      });
      const mockCronJob = { start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const Sentry = await import("@sentry/nextjs");
      const mockWithMonitor = vi.mocked(Sentry.withMonitor);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      const callback = mockSchedule.mock.calls[0][1] as unknown as () => Promise<void>;
      await callback();

      expect(mockWithMonitor).toHaveBeenCalledTimes(1);
      expect(mockProcessTurn).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe("backup turn cron callback", () => {
    it("skips backup turn in fast mode", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        fastMode: true,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      // backup cron is the second schedule call
      const backupCallback = mockSchedule.mock.calls[1][1];
      await backupCallback();

      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("skips backup turn when isProcessing is true with a fresh heartbeat", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        fastMode: false,
        isProcessing: true,
        processingHeartbeatAt: new Date(),
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const backupCallback = mockSchedule.mock.calls[1][1];
      await backupCallback();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        "Backup turn skipped; turn already in progress",
        { source: "backup", outcome: "skipped", reason: "lock" }
      );
      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("falls through to processTurn on backup cron when the lock heartbeat is stale", async () => {
      // Same stuck-lock recovery as primary cron, for the non-fastMode backup
      // path. Without this, live (which doesn't run fastMode) would have no
      // backup recovery mechanism either.
      mockInitializeGameState.mockResolvedValue(undefined);
      const staleHeartbeat = new Date(Date.now() - 25 * 60 * 1000);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        fastMode: false,
        isProcessing: true,
        processingHeartbeatAt: staleHeartbeat,
        lastProcessed: new Date(),
      });
      mockShouldFireBackupTurn.mockResolvedValue(true);
      mockProcessTurn.mockResolvedValue({} as any);
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const backupCallback = mockSchedule.mock.calls[1][1] as () => Promise<void>;
      await backupCallback();

      expect(mockProcessTurn).toHaveBeenCalled();
    });

    it("dispatches the half-hour tick against the clock and world used by the backup decision", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      const state = {
        currentTurn: 1,
        worldEpochId: "world-a",
        isActive: true,
        fastMode: false,
        lastProcessed: new Date(),
      };
      mockGetGameState.mockResolvedValue(state);
      mockShouldFireBackupTurn.mockResolvedValue(false);
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const backupCallback = mockSchedule.mock.calls[1][1];
      await backupCallback();

      expect(mockShouldFireBackupTurn).toHaveBeenCalledWith(expect.any(Date), state);
      expect(mockRunHalfHourTick).toHaveBeenCalledWith(
        mockShouldFireBackupTurn.mock.calls[0][0],
        undefined,
        state
      );
      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        expect.stringContaining("Backup turn skipped; primary already processed this hour")
      );
      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("processes backup turn when shouldFireBackupTurn returns true", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        fastMode: false,
        lastProcessed: new Date(),
      });
      mockShouldFireBackupTurn.mockResolvedValue(true);
      mockProcessTurn.mockResolvedValue({
        success: true,
        turn: 2,
        message: "Turn completed",
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();

      const backupCallback = mockSchedule.mock.calls[1][1];
      await backupCallback();

      expect(mockShouldFireBackupTurn).toHaveBeenCalled();
      expect(mockProcessTurn).toHaveBeenCalled();
      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        "Turn outcome",
        expect.objectContaining({ source: "backup", outcome: "advanced", turn: 2 })
      );
    });
  });

  // Added 2026-08-28. A process that dies mid-turn (redeploy SIGTERM, heapWatchdog
  // trip, hard V8 OOM) leaves isProcessing set with a frozen heartbeat. Recovery
  // used to depend on the :00 / :30 turn crons, so a turn killed at :05 stayed
  // wedged on "Processing..." until :30. This sweep bounds that to ~5 minutes past
  // the stale window — while never STARTING a turn that is merely due.
  describe("stuck turn-lock recovery sweep", () => {
    const STALE = new Date(Date.now() - 45 * 60 * 1000);
    const FRESH = new Date();

    function armCron() {
      const mockCronJob = { start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() };
      mockSchedule.mockReturnValue(mockCronJob as any);
    }

    it("takes over when a processing lock has gone stale", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 457,
        isActive: true,
        isProcessing: true,
        processingKind: "turn",
        processingTargetTurn: 458,
        processingPhase: "bannedShareholderRelease",
        processingHeartbeatAt: STALE,
      });
      armCron();

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();

      expect(mockProcessTurn).toHaveBeenCalledTimes(1);
      expect(mockAlertOps).toHaveBeenCalledTimes(1);
    });

    it("resumes an already abandoned lock without a second alert", async () => {
      mockGetGameState.mockResolvedValue({
        isActive: true,
        isProcessing: true,
        processingKind: "turn",
        processingHeartbeatAt: STALE,
        processingAbandonedAt: STALE,
      });
      armCron();
      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();
      expect(mockAbandon).not.toHaveBeenCalled();
      expect(mockAlertOps).not.toHaveBeenCalled();
      expect(mockProcessTurn).toHaveBeenCalledTimes(1);
    });

    it("resumes a freshly abandoned shutdown lock immediately without waiting for stale age", async () => {
      const fresh = new Date(Date.now() - 30_000);
      mockGetGameState.mockResolvedValue({
        isActive: true,
        isProcessing: true,
        processingKind: "turn",
        processingHeartbeatAt: fresh,
        processingAbandonedAt: fresh,
      });
      armCron();
      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();
      expect(mockAbandon).not.toHaveBeenCalled();
      expect(mockAlertOps).not.toHaveBeenCalled();
      expect(mockProcessTurn).toHaveBeenCalledTimes(1);
    });

    it("does not alert or resume if the lock changed", async () => {
      mockGetGameState.mockResolvedValue({
        isActive: true,
        isProcessing: true,
        processingKind: "turn",
        processingHeartbeatAt: STALE,
      });
      mockAbandon.mockResolvedValue({ modifiedCount: 0 });
      armCron();
      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();
      expect(mockAlertOps).not.toHaveBeenCalled();
      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("leaves a healthy in-flight turn alone", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 457,
        isActive: true,
        isProcessing: true,
        processingKind: "turn",
        processingTargetTurn: 458,
        processingHeartbeatAt: FRESH,
      });
      armCron();

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();

      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    // The load-bearing guarantee: this sweep is recovery-only. If it ever fell
    // through to processTurn on an idle game it would advance the game clock
    // every 5 minutes instead of hourly.
    it("never starts a turn when no lock is held", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 457,
        isActive: true,
        isProcessing: false,
      });
      armCron();

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();

      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    // #1208: a turn that ran past the 20-minute stale threshold WITHOUT
    // heartbeating was taken over while still alive, re-running news-emitting
    // phases and posting duplicate World News. This sweep checks every 5 minutes
    // instead of every 30, so it must wait longer than the :00/:30 crons before
    // repossessing, or it sharply raises the odds of stealing from a turn that
    // is merely blocked rather than dead.
    it("waits longer than the turn crons before repossessing a stale lock", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 457,
        isActive: true,
        isProcessing: true,
        processingKind: "turn",
        processingTargetTurn: 458,
        // 25 minutes: past TURN_LOCK_STALE_MS (20 min), so the :00/:30 crons
        // would already act, but inside this sweep's doubled window.
        processingHeartbeatAt: new Date(Date.now() - 25 * 60 * 1000),
      });
      armCron();

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();

      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    // gameState's processing lock is shared with other long operations. The
    // forex migration holds it as processingKind "forexMigration", and
    // processTurn's crash-recovery guard bails on a non-turn kind — so falling
    // through would run a NORMAL turn, advancing the game clock at an arbitrary
    // 5-minute boundary instead of on the hour.
    it("ignores a stale lock belonging to a non-turn operation", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 457,
        isActive: true,
        isProcessing: true,
        processingKind: "forexMigration",
        processingHeartbeatAt: STALE,
      });
      armCron();

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();

      expect(mockProcessTurn).not.toHaveBeenCalled();
    });

    it("does nothing while the game is paused", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 457,
        isActive: false,
        isProcessing: true,
        processingHeartbeatAt: STALE,
      });
      armCron();

      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(STUCK_LOCK_SWEEP_SCHEDULE)();

      expect(mockProcessTurn).not.toHaveBeenCalled();
    });
  });

  // Share-fill orphan recovery (issue #1672): a periodic sweep outside
  // processTurn re-drives lonely receipts with a bounded fair pass. It must
  // never run alongside a turn, and its registration must not leak across
  // re-init/restart/stop.
  describe("share-fill recovery sweep", () => {
    function armCron() {
      const mockCronJob = { start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() };
      mockSchedule.mockReturnValue(mockCronJob as any);
    }

    it("registers on staggered slots clear of turn ticks and the stock refresh", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
      armCron();

      const { initializeCronJobs, SHARE_FILL_RECOVERY_SCHEDULE } = await import("./cron");
      await initializeCronJobs();

      expect(SHARE_FILL_RECOVERY_SCHEDULE).toBe("7,22,37,52 * * * *");
      // Throws instead of returning undefined, so a renamed schedule fails loudly.
      expect(() => findScheduledCallback(SHARE_FILL_RECOVERY_SCHEDULE)).not.toThrow();
    });

    it("runs the pass with the live db when no turn is in flight", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        isProcessing: false,
      });
      armCron();

      const { initializeCronJobs, SHARE_FILL_RECOVERY_SCHEDULE } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(SHARE_FILL_RECOVERY_SCHEDULE)();

      expect(mockGetDb).toHaveBeenCalledTimes(1);
      expect(mockRunShareFillRecoveryPass).toHaveBeenCalledTimes(1);
      expect(mockRunShareFillRecoveryPass).toHaveBeenCalledWith(
        await mockGetDb.mock.results[0].value
      );
    });

    it("skips without touching the database while the game is paused", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: false,
        isProcessing: false,
      });
      armCron();

      const { initializeCronJobs, SHARE_FILL_RECOVERY_SCHEDULE } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(SHARE_FILL_RECOVERY_SCHEDULE)();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        expect.stringContaining("Share-fill recovery skipped - world inactive")
      );
      expect(mockGetDb).not.toHaveBeenCalled();
      expect(mockRunShareFillRecoveryPass).not.toHaveBeenCalled();
    });

    it("skips without touching the database when game state is missing", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState
        .mockResolvedValueOnce({ currentTurn: 1, isActive: true })
        .mockResolvedValue(null);
      armCron();

      const { initializeCronJobs, SHARE_FILL_RECOVERY_SCHEDULE } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(SHARE_FILL_RECOVERY_SCHEDULE)();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        expect.stringContaining("Share-fill recovery skipped - world inactive")
      );
      expect(mockGetDb).not.toHaveBeenCalled();
      expect(mockRunShareFillRecoveryPass).not.toHaveBeenCalled();
    });

    it("skips while a turn holds the lock with a fresh heartbeat", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        isProcessing: true,
        processingHeartbeatAt: new Date(),
      });
      armCron();

      const { initializeCronJobs, SHARE_FILL_RECOVERY_SCHEDULE } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(SHARE_FILL_RECOVERY_SCHEDULE)();

      expect(infoSpy).toHaveBeenCalledWith(
        "Cron",
        expect.stringContaining("Share-fill recovery skipped; turn in progress")
      );
      expect(mockGetDb).not.toHaveBeenCalled();
      expect(mockRunShareFillRecoveryPass).not.toHaveBeenCalled();
    });

    it("also skips on a stale lock — a stale turn may still be alive, recovery just defers", async () => {
      // Deliberate difference from the turn crons: those must take over stale
      // locks, but recovery is deferrable best-effort, so it never contends
      // with a turn that might still be running (#1208).
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        isProcessing: true,
        processingHeartbeatAt: new Date(Date.now() - 25 * 60 * 1000),
      });
      armCron();

      const { initializeCronJobs, SHARE_FILL_RECOVERY_SCHEDULE } = await import("./cron");
      await initializeCronJobs();
      await findScheduledCallback(SHARE_FILL_RECOVERY_SCHEDULE)();

      expect(mockRunShareFillRecoveryPass).not.toHaveBeenCalled();
    });

    it("does not leak the registration on re-init, restart, or stop", async () => {
      // Distinct handles per expression prove the recovery registration
      // itself is stopped, not just the shared-handle count. The per-test
      // mockImplementation is reset at the end so later tests keep their
      // own mockReturnValue behavior.
      const handles = new Map<string, { destroy: ReturnType<typeof vi.fn> }>();
      mockSchedule.mockImplementation((expression: string) => {
        const handle = { start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() };
        handles.set(expression, handle);
        return handle;
      });
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });

      const {
        initializeCronJobs,
        restartCronWithSchedule,
        stopCronJobs,
        SHARE_FILL_RECOVERY_SCHEDULE,
      } = await import("./cron");
      try {
        await initializeCronJobs();
        const firstHandle = handles.get(SHARE_FILL_RECOVERY_SCHEDULE);
        expect(firstHandle).toBeDefined();

        // Re-init stops the previous registration before replacing it.
        await initializeCronJobs();
        expect(firstHandle!.destroy).toHaveBeenCalledTimes(1);

        // Restart stops the current registration, then re-inits from null.
        const currentHandle = handles.get(SHARE_FILL_RECOVERY_SCHEDULE);
        await restartCronWithSchedule();
        expect(currentHandle!.destroy).toHaveBeenCalledTimes(1);

        // Stop halts the latest registration.
        const latestHandle = handles.get(SHARE_FILL_RECOVERY_SCHEDULE);
        stopCronJobs();
        expect(latestHandle!.destroy).toHaveBeenCalledTimes(1);
      } finally {
        mockSchedule.mockReset();
      }
    });

    it("does not start a schedule in a process that owns none", async () => {
      const { restartCronWithSchedule, stopCronJobs } = await import("./cron");
      stopCronJobs();
      mockSchedule.mockClear();
      expect(await restartCronWithSchedule()).toBe(false);
      expect(mockSchedule).not.toHaveBeenCalled();
    });
  });

  describe("market tick cron callback", () => {
    const init = async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);
      const { initializeCronJobs } = await import("./cron");
      await initializeCronJobs();
    };

    it("runs the market tick at :15 and :45", async () => {
      mockRunMarketTick.mockResolvedValueOnce({ turn: 1, corpsRepriced: 3 });
      await init();
      await findScheduledCallback(STOCK_EXCHANGE_SCHEDULE)();
      expect(mockRunMarketTick).toHaveBeenCalledTimes(1);
    });

    it("logs a skip when the tick declines (inactive or live turn lock)", async () => {
      mockRunMarketTick.mockResolvedValueOnce(null);
      await init();
      await findScheduledCallback(STOCK_EXCHANGE_SCHEDULE)();
      expect(infoSpy).toHaveBeenCalledWith("Cron", expect.stringContaining("Market tick skipped"));
    });
  });

  it("runs each NPP group in its own checkpoint and replaces and stops all schedules", async () => {
    const handles = new Map<string, { destroy: ReturnType<typeof vi.fn> }>();
    mockSchedule.mockImplementation((expression: string) => {
      const handle = { start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() };
      handles.set(expression, handle);
      return handle;
    });
    mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
    const { initializeCronJobs, restartCronWithSchedule, stopCronJobs } = await import("./cron");
    const schedules = ["12,16 * * * *", "19,26 * * * *", "39 * * * *", "48 * * * *"];

    await initializeCronJobs();
    for (const schedule of schedules) await findScheduledCallback(schedule)();
    expect(mockRunNppSubhourTick.mock.calls).toEqual([
      ["postTurn"],
      ["groupA"],
      ["groupB"],
      ["preTurn"],
    ]);
    expect(mockTrackCheckpoint.mock.calls.map(([kind]) => kind)).toEqual([
      "npp-post-turn",
      "npp-group-a",
      "npp-group-b",
      "npp-pre-turn",
    ]);

    const initialHandles = schedules.map((schedule) => handles.get(schedule)!);
    await restartCronWithSchedule();
    for (const handle of initialHandles) expect(handle.destroy).toHaveBeenCalledTimes(1);
    const restartedHandles = schedules.map((schedule) => handles.get(schedule)!);
    stopCronJobs();
    for (const handle of restartedHandles) expect(handle.destroy).toHaveBeenCalledTimes(1);
  });

  it("captures an NPP tick failure once with its checkpoint tag", async () => {
    const failure = new Error("NPP tick failed");
    mockRunNppSubhourTick.mockRejectedValueOnce(failure);
    mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
    mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn() });
    const { initializeCronJobs } = await import("./cron");
    const { captureException } = await import("@sentry/nextjs");

    await initializeCronJobs();
    await expect(findScheduledCallback("12,16 * * * *")()).resolves.toBeUndefined();

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({ tags: { component: "cron" } })
    );
    expect(mockSetSentryTag).toHaveBeenCalledWith("job", "npp-post-turn");
  });

  it("captures a fatal fog refresh failure once at the cron boundary", async () => {
    const failure = new Error("Fog query failed");
    mockGetDb.mockRejectedValueOnce(failure);
    mockGetGameState.mockResolvedValue({ currentTurn: 1, isActive: true });
    mockSchedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn() });
    const { initializeCronJobs } = await import("./cron");
    const { captureException } = await import("@sentry/nextjs");

    await initializeCronJobs();
    const fog = mockSchedule.mock.calls.filter(([schedule]) => schedule === "0 * * * *")[1][1];
    await expect(fog()).resolves.toBeUndefined();

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(failure, expect.anything());
    expect(mockSetSentryTag).toHaveBeenCalledWith("job", "fogOfWar");
  });

  describe("stopCronJobs", () => {
    it("stops cron job and sets to null", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs, stopCronJobs } = await import("./cron");
      await initializeCronJobs();
      stopCronJobs();

      expect(mockCronJob.destroy).toHaveBeenCalled();
      expect(infoSpy).toHaveBeenCalledWith("Cron", expect.stringContaining("Cron jobs stopped"));
    });

    it("logs stop message even when cron job is not initialized", async () => {
      // stopCronJobs always emits the "jobs stopped" log — the function is
      // idempotent and the log tracks intent, not actual state changes.
      const { stopCronJobs } = await import("./cron");
      stopCronJobs();

      expect(infoSpy).toHaveBeenCalledWith("Cron", expect.stringContaining("Cron jobs stopped"));
    });
  });

  describe("getCronStatus", () => {
    it("returns running: false when cron not initialized", async () => {
      const { getCronStatus } = await import("./cron");
      const status = getCronStatus();
      expect(status.running).toBe(false);
    });

    it("returns running: true when cron is initialized", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs, getCronStatus } = await import("./cron");
      await initializeCronJobs();

      const status = getCronStatus();
      expect(status.running).toBe(true);
    });

    it("returns running: false after cron is stopped", async () => {
      mockInitializeGameState.mockResolvedValue(undefined);
      mockGetGameState.mockResolvedValue({
        currentTurn: 1,
        isActive: true,
        lastProcessed: new Date(),
      });
      const mockCronJob = {
        start: vi.fn(),
        destroy: vi.fn(),
        getStatus: vi.fn(),
      };
      mockSchedule.mockReturnValue(mockCronJob as any);

      const { initializeCronJobs, stopCronJobs, getCronStatus } = await import("./cron");
      await initializeCronJobs();
      stopCronJobs();

      const status = getCronStatus();
      expect(status.running).toBe(false);
    });
  });
});

describe("cron jobs with TURN_CRON_MINUTE=30", () => {
  const previous = process.env.TURN_CRON_MINUTE;

  beforeEach(() => {
    process.env.TURN_CRON_MINUTE = "30";
    vi.resetModules();
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.TURN_CRON_MINUTE;
    else process.env.TURN_CRON_MINUTE = previous;
    vi.resetModules();
  });

  it("schedules the turn and fog of war at :30, the backup at :00, and leaves the market tick alone", async () => {
    const cron = await import("node-cron");
    const turnSystem = await import("./turnSystem");
    const schedule = vi.mocked(cron.createTask);
    schedule.mockReturnValue({ start: vi.fn(), destroy: vi.fn(), getStatus: vi.fn() } as any);
    vi.mocked(turnSystem.initializeGameState).mockResolvedValue(undefined as any);
    vi.mocked(turnSystem.getGameState).mockResolvedValue({
      currentTurn: 1,
      isActive: true,
      fastMode: false,
    } as any);
    const { logger } = await import("@/lib/observability/logger");
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});

    const { initializeCronJobs, MARKET_TICK_SCHEDULE } = await import("./cron");
    await initializeCronJobs();

    info.mockRestore();
    const expressions = schedule.mock.calls.map((call) => call[0]);
    expect(expressions.filter((e) => e === "30 * * * *")).toHaveLength(2); // turn + fog of war
    expect(expressions).toContain("0 * * * *"); // backup tick
    expect(expressions).toContain(MARKET_TICK_SCHEDULE);
    expect(expressions).toContain("49,56 * * * *");
    expect(expressions).toContain("9 * * * *");
    expect(MARKET_TICK_SCHEDULE).toBe("15,45 * * * *");
  }, 30_000);
});
