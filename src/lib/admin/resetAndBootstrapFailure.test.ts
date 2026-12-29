/**
 * The orchestrator's failure behaviour.
 *
 * The real phases call ~100 seeders and reach `getDb()`, so they are mocked;
 * what is under test is the orchestration around them — that a run is always
 * recorded, that a structural abort is recorded as such, and that the record is
 * opened BEFORE anything is destroyed.
 */
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { SeedDiagnosticReport } from "@/lib/admin/seedDiagnostic/types";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

// Seed data is checked by the seed contract suite; this suite covers orchestration.
vi.mock("@/lib/seeds/contract/checkSeedContract", () => ({
  assertSeedContract: vi.fn(),
  checkSeedContract: vi.fn(() => []),
}));
vi.mock("@/lib/mongodb", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mongodb")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/lib/admin/resetGameWorld", () => ({ resetGameWorld: vi.fn() }));
vi.mock("@/lib/admin/bootstrapGameWorld", () => ({ bootstrapGameWorld: vi.fn() }));
vi.mock("@/lib/admin/finalizeResetGameWorld", () => ({ finalizeResetGameWorld: vi.fn() }));
vi.mock("@/lib/admin/resetFundedOpening", () => ({
  openResetWorldFunded: vi.fn(async () => ({
    capacityFilled: 0,
    statePricesFilled: 0,
    openingSectors: 1,
    producerMarketLiveFromTurn: 2,
  })),
}));
vi.mock("@/lib/admin/resetContract/residueScan", () => ({
  runResidueScan: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/maintenanceStatus", () => ({
  enableMaintenanceMode: vi.fn(),
  normalizeMaintenanceMode: vi.fn(),
}));
vi.mock("@/lib/admin/seedDiagnostic", () => ({
  runSeedDiagnostic: vi.fn().mockResolvedValue({ summary: { critical: 0 } }),
  formatDiagnosticSummary: vi.fn().mockReturnValue("diagnostic ok"),
  captureSeedBaseline: vi.fn(),
  diagnosticErrorReport: vi.fn().mockReturnValue({}),
}));

const okTeardown = {
  message: "reset done",
  details: {
    officialsDeleted: 0,
    electionsDeleted: 0,
    nppsDeleted: 0,
    statePartyElectionsDeleted: 0,
    stateBillsDeleted: 0,
  },
};

const okFinalize = {
  demographicsReset: 0,
  customPartiesDeleted: 0,
  partyOrgRecordsDeleted: 0,
  finalizeLog: [],
  adminDetails: "Game reset: 0 characters retired",
};

describe("resetAndBootstrapGameWorld — failure handling", () => {
  // Loading the whole reset path is slow on a busy machine; keep it out of the first test's limit.
  beforeAll(async () => {
    await import("./resetAndBootstrapGameWorld");
  }, 120_000);

  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { runSeedDiagnostic, captureSeedBaseline } = await import("@/lib/admin/seedDiagnostic");
    vi.mocked(runSeedDiagnostic).mockResolvedValue({
      _id: new ObjectId(),
      ranAt: new Date("2026-09-30"),
      mode: "conformance",
      trigger: "post-reset",
      preset: "1953-default",
      turn: 1,
      calendarTurn: 1,
      summary: { ok: 1, warn: 0, critical: 0 },
      checks: [],
    });
    vi.mocked(captureSeedBaseline).mockResolvedValue({
      _id: "current",
      preset: "1953-default",
      capturedAt: new Date("2026-09-30"),
      turn: 1,
      calendarTurn: 1,
      metrics: {},
    });
    db = createMockDb();
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    const { finalizeResetGameWorld } = await import("@/lib/admin/finalizeResetGameWorld");
    vi.mocked(resetGameWorld).mockResolvedValue(okTeardown as never);
    vi.mocked(bootstrapGameWorld).mockResolvedValue({} as never);
    vi.mocked(finalizeResetGameWorld).mockResolvedValue(okFinalize as never);
  });

  afterEach(() => vi.unstubAllEnvs());

  const run = async () => {
    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    return resetAndBootstrapGameWorld({
      db: db as unknown as Db,
      preset: "1953-default",
      adminUsername: "arlebina",
    } as never);
  };

  const closeUpdate = () =>
    db.collectionMocks.adminLogs!.updateOne.mock.calls[0]![1] as { $set: Record<string, unknown> };

  it("threads explicit 1991 none through every phase and starts partyless founding", async () => {
    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    const { resetGameWorld } = await import("./resetGameWorld");
    const { bootstrapGameWorld } = await import("./bootstrapGameWorld");
    const { finalizeResetGameWorld } = await import("./finalizeResetGameWorld");
    await resetAndBootstrapGameWorld({
      db: db as unknown as Db,
      preset: "1991-default",
      startingParties: "none",
      preIteration: true,
    });
    expect(resetGameWorld).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        preset: "1991-default",
        startingParties: "none",
        preIteration: true,
      })
    );
    expect(bootstrapGameWorld).toHaveBeenCalledWith(
      expect.objectContaining({
        preset: "1991-default",
        startingParties: "none",
        preIteration: true,
      })
    );
    expect(finalizeResetGameWorld).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ preset: "1991-default", startingParties: "none" })
    );
  });

  it("drops a retired market collection after teardown and before bootstrap", async () => {
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    const order: string[] = [];
    (db as unknown as { dropCollection: unknown }).dropCollection = vi.fn(async (name: string) => {
      order.push(`drop-${name}`);
      return true;
    });
    vi.mocked(resetGameWorld).mockImplementation(async () => {
      order.push("teardown");
      return okTeardown as never;
    });
    vi.mocked(bootstrapGameWorld).mockImplementation(async () => {
      order.push("bootstrap");
      return {} as never;
    });

    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    await resetAndBootstrapGameWorld({
      db: db as unknown as Db,
      preset: "1991-default",
      startingParties: "none",
      resetReference: true,
    });

    expect(order).toEqual(["teardown", "drop-unownedSectors", "bootstrap"]);
  });

  it("empties every rebuilt reference collection before a reference rebuild of any preset", async () => {
    const { REFERENCE_REBUILD_CLEARED_COLLECTIONS } =
      await import("@/lib/admin/seed/referenceRebuildClear");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    const cleared = new Set<string>();
    for (const { name } of REFERENCE_REBUILD_CLEARED_COLLECTIONS) {
      db.collection(name).deleteMany.mockImplementation(async (filter: unknown) => {
        if (Object.keys(filter ?? {}).length > 0) return { deletedCount: 0 } as never;
        expect(vi.mocked(bootstrapGameWorld)).not.toHaveBeenCalled();
        cleared.add(name);
        return { deletedCount: 1 } as never;
      });
    }

    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    const result = await resetAndBootstrapGameWorld({
      db: db as unknown as Db,
      preset: "1953-default",
    });

    expect([...cleared].sort()).toEqual(
      REFERENCE_REBUILD_CLEARED_COLLECTIONS.map(({ name }) => name).sort()
    );
    expect(vi.mocked(bootstrapGameWorld)).toHaveBeenCalledOnce();
    expect(result.logs.join(" ")).toContain("Cleared reference data for rebuild");
  });

  it("clears embedded political runtime channels after teardown and before the new seed", async () => {
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    const order: string[] = [];
    vi.mocked(resetGameWorld).mockImplementation(async () => {
      order.push("teardown");
      return okTeardown as never;
    });
    db.collection("politicalMetrics").updateMany.mockImplementation(async () => {
      order.push("clear-political-runtime");
      return { modifiedCount: 14 } as never;
    });
    vi.mocked(bootstrapGameWorld).mockImplementation(async () => {
      order.push("bootstrap");
      return {} as never;
    });

    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    await resetAndBootstrapGameWorld({
      db: db as unknown as Db,
      preset: "1953-default",
      resetReference: false,
    });

    expect(order).toEqual(["teardown", "clear-political-runtime", "bootstrap"]);
    expect(db.collectionMocks.politicalMetrics?.updateMany).toHaveBeenCalledWith(
      {},
      {
        $unset: {
          appliedEventEffects: "",
          cabinetResiduals: "",
          cabinetResidualsBySource: "",
          labourResiduals: "",
          livingConflictResiduals: "",
        },
      }
    );
  });

  it("clears embedded macro runtime channels and national rollups after teardown and before bootstrap", async () => {
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    const order: string[] = [];
    vi.mocked(resetGameWorld).mockImplementation(async () => {
      order.push("teardown");
      return okTeardown as never;
    });
    db.collection("macroMetrics").updateMany.mockImplementation(async () => {
      order.push("clear-macro-runtime");
      return { modifiedCount: 81 } as never;
    });
    db.collection("macroMetrics").deleteMany.mockImplementation(async () => {
      order.push("delete-national-rollups");
      return { deletedCount: 9 } as never;
    });
    db.collection("states").updateMany.mockImplementation(async () => {
      order.push("clear-state-runtime");
      return { modifiedCount: 226 } as never;
    });
    vi.mocked(bootstrapGameWorld).mockImplementation(async () => {
      order.push("bootstrap");
      return {} as never;
    });

    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    const result = await resetAndBootstrapGameWorld({
      db: db as unknown as Db,
      preset: "1953-default",
      resetReference: false,
    });

    expect(order).toEqual([
      "teardown",
      "clear-state-runtime",
      "clear-macro-runtime",
      "delete-national-rollups",
      "bootstrap",
    ]);
    expect(db.collectionMocks.macroMetrics?.updateMany).toHaveBeenCalledOnce();
    expect(db.collectionMocks.macroMetrics?.deleteMany).toHaveBeenCalledWith({
      _id: { $in: expect.arrayContaining(["federal", "uk_national", "su_national"]) },
    });
    expect(result.logs.join(" ")).toContain("removed 9 derived national rollup(s)");
    expect(db.collectionMocks.states?.updateMany).toHaveBeenCalledOnce();
  });

  it("aborts before bootstrap when preserve-reference state cleanup fails", async () => {
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    const order: string[] = [];
    vi.mocked(resetGameWorld).mockImplementation(async () => {
      order.push("teardown");
      return okTeardown as never;
    });
    db.collection("states").updateMany.mockImplementation(async () => {
      order.push("clear-state-runtime");
      throw new Error("state cleanup failed");
    });

    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    await expect(
      resetAndBootstrapGameWorld({
        db: db as unknown as Db,
        preset: "1953-default",
        resetReference: false,
      })
    ).rejects.toThrow("state cleanup failed");

    expect(order).toEqual(["teardown", "clear-state-runtime"]);
    expect(vi.mocked(bootstrapGameWorld)).not.toHaveBeenCalled();
    expect(closeUpdate().$set["resetRun.status"]).toBe("failed");
  });

  it("aborts before bootstrap when macro runtime cleanup fails", async () => {
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    const order: string[] = [];
    vi.mocked(resetGameWorld).mockImplementation(async () => {
      order.push("teardown");
      return okTeardown as never;
    });
    db.collection("macroMetrics").updateMany.mockImplementation(async () => {
      order.push("clear-macro-runtime");
      throw new Error("macro cleanup failed");
    });

    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    await expect(
      resetAndBootstrapGameWorld({
        db: db as unknown as Db,
        preset: "1991-default",
        startingParties: "none",
      })
    ).rejects.toThrow("macro cleanup failed");

    expect(order).toEqual(["teardown", "clear-macro-runtime"]);
    expect(vi.mocked(bootstrapGameWorld)).not.toHaveBeenCalled();
    expect(closeUpdate().$set["resetRun.status"]).toBe("failed");
  });

  it("rejects unsupported empty starts before sealing or touching the database", async () => {
    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    await expect(
      resetAndBootstrapGameWorld({
        db: db as unknown as Db,
        preset: "2019-default",
        startingParties: "none",
      })
    ).rejects.toThrow("not supported for 2019-default");
    expect(Object.keys(db.collectionMocks)).toHaveLength(0);
  });

  it("rejects a v2 bootstrap whose fresh world identity was not seeded", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      resetSystemSelections: { metrics: "v2" },
    });
    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    const { enableMaintenanceMode } = await import("@/lib/maintenanceStatus");
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    await expect(
      resetAndBootstrapGameWorld({ db: db as unknown as Db, preset: "1991-default" })
    ).rejects.toThrow("Fresh reset state is missing the metrics v2 world identity");
    expect(vi.mocked(enableMaintenanceMode)).toHaveBeenCalled();
    expect(db.collectionMocks.gameState.updateOne).toHaveBeenCalled();
    expect(vi.mocked(resetGameWorld)).toHaveBeenCalledOnce();
  });

  it("passes the pre-seal version snapshot into teardown", async () => {
    const selection = {
      _id: "current",
      resetSystemSelections: { metrics: "v1", legislation: "v1", cabinet: "v1" },
    };
    db.collection("gameState").findOne.mockResolvedValue(selection);
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    await run();
    expect(vi.mocked(resetGameWorld).mock.calls[0]?.[1]).toMatchObject({
      versionSelectionSnapshot: selection,
    });
  });

  it.each(["AUTH_SECRET", "ADMIN_REGISTRATION_KEY", "CRON_SECRET"] as const)(
    "rejects missing %s before any reset mutation",
    async (missing) => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1/fixture-world");
      vi.stubEnv("MONGODB_DB", "fixture-world");
      vi.stubEnv("AUTH_SECRET", "reset-orchestrator-test-secret");
      vi.stubEnv("ADMIN_REGISTRATION_KEY", "admin-key");
      vi.stubEnv("CRON_SECRET", "cron-key");
      vi.stubEnv(missing, "");

      const { enableMaintenanceMode } = await import("@/lib/maintenanceStatus");
      const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
      const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");

      await expect(run()).rejects.toThrow(missing);

      expect(enableMaintenanceMode).not.toHaveBeenCalled();
      expect(resetGameWorld).not.toHaveBeenCalled();
      expect(bootstrapGameWorld).not.toHaveBeenCalled();
      expect(Object.keys(db.collectionMocks)).toHaveLength(0);
    }
  );

  it("rejects a connected world different from the application before any mutation", async () => {
    vi.stubEnv("MONGODB_DB", "fixture-world");
    Object.defineProperty(db, "databaseName", { value: "other-world" });
    const { enableMaintenanceMode } = await import("@/lib/maintenanceStatus");
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");

    await expect(run()).rejects.toThrow("connected database other-world");

    expect(enableMaintenanceMode).not.toHaveBeenCalled();
    expect(resetGameWorld).not.toHaveBeenCalled();
    expect(bootstrapGameWorld).not.toHaveBeenCalled();
    expect(Object.keys(db.collectionMocks)).toHaveLength(0);
  });

  it("refuses a preset that fails the seed contract before touching the world", async () => {
    const { assertSeedContract } = await import("@/lib/seeds/contract/checkSeedContract");
    const { SeedContractError } = await import("@/lib/seeds/contract/seedContractError");
    vi.mocked(assertSeedContract).mockImplementationOnce(() => {
      throw new SeedContractError("1953-default", [{ dataset: "fxRates", detail: "missing" }]);
    });
    const { enableMaintenanceMode } = await import("@/lib/maintenanceStatus");
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");

    await expect(run()).rejects.toThrow(SeedContractError);

    expect(enableMaintenanceMode).not.toHaveBeenCalled();
    expect(resetGameWorld).not.toHaveBeenCalled();
    expect(bootstrapGameWorld).not.toHaveBeenCalled();
    expect(Object.keys(db.collectionMocks)).toHaveLength(0);
  });

  it("opens the audit row BEFORE teardown runs", async () => {
    // If this inverts, the design reproduces the exact bug it fixes: a reset
    // that dies in teardown leaves no trace at all.
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    const order: string[] = [];
    // `createMockDb` builds collection stubs lazily, so prime this one before
    // reaching for it — the orchestrator has not touched it yet.
    db.collection("adminLogs").insertOne.mockImplementation(async () => {
      order.push("open");
      return { insertedId: "x" };
    });
    vi.mocked(resetGameWorld).mockImplementation(async () => {
      order.push("teardown");
      return okTeardown as never;
    });

    await run();
    expect(order).toEqual(["open", "teardown"]);
  });

  it("closes the row failed with the phase when teardown throws", async () => {
    const { resetGameWorld } = await import("@/lib/admin/resetGameWorld");
    vi.mocked(resetGameWorld).mockRejectedValue(new Error("wipe died"));

    await expect(run()).rejects.toThrow("wipe died");

    expect(closeUpdate().$set["resetRun.status"]).toBe("failed");
    expect(closeUpdate().$set["resetRun.phaseReached"]).toBe("teardown");
    expect(db.collectionMocks.gameConfig!.updateOne).toHaveBeenCalled();
  });

  it("closes the row failed when the BUILD phase throws", async () => {
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    vi.mocked(bootstrapGameWorld).mockRejectedValue(new Error("seed died"));

    await expect(run()).rejects.toThrow("seed died");
    expect(closeUpdate().$set["resetRun.status"]).toBe("failed");
    expect(closeUpdate().$set["resetRun.phaseReached"]).toBe("build");
  });

  it("marks a clean run succeeded and captures the baseline", async () => {
    const { captureSeedBaseline } = await import("@/lib/admin/seedDiagnostic");
    const result = await run();
    expect(result.status).toBe("succeeded");
    expect(result.readiness).toEqual({
      status: "healthy",
      criticalChecks: [],
      baselineCaptured: true,
      residueViolations: [],
    });
    expect(closeUpdate().$set["resetRun.status"]).toBe("succeeded");
    expect(captureSeedBaseline).toHaveBeenCalled();
  });

  it("clears an idle turn fence left by the replaced world before the residue scan", async () => {
    const { IDLE_TURN_FENCE_FILTER, STALE_TURN_FENCE_RESET } =
      await import("./resetAndBootstrapGameWorld");
    await run();
    expect(db.collectionMocks.gameState?.updateOne).toHaveBeenCalledWith(IDLE_TURN_FENCE_FILTER, {
      $set: STALE_TURN_FENCE_RESET,
    });
    expect(IDLE_TURN_FENCE_FILTER.$or).toEqual(
      expect.arrayContaining([
        { processingTargetTurn: { $ne: null } },
        { processingHeldAt: { $ne: null } },
        { processingHoldReason: { $ne: null } },
        { processingAbandonedAt: { $ne: null } },
        { processingEngine: { $ne: null } },
      ])
    );
  });

  it("opens the fresh world on the funded market", async () => {
    const { openResetWorldFunded } = await import("@/lib/admin/resetFundedOpening");
    const result = await run();
    expect(openResetWorldFunded).toHaveBeenCalledOnce();
    expect(result.logs.join(" ")).toContain("Funded market open: first funded turn 2");
  });

  it("keeps turns stopped when the funded opening fails", async () => {
    const { openResetWorldFunded } = await import("@/lib/admin/resetFundedOpening");
    vi.mocked(openResetWorldFunded).mockRejectedValueOnce(
      new Error("Funded opening blocked (1): x")
    );
    const result = await run();
    expect(result.status).toBe("partial");
    expect(result.readiness.residueViolations).toEqual([
      "funded opening failed: Funded opening blocked (1): x",
    ]);
    expect(closeUpdate().$set["resetRun.residueViolations"]).toBe(1);
  });

  it("keeps the world paused and lists every residue violation in the run record", async () => {
    const { runResidueScan } = await import("@/lib/admin/resetContract/residueScan");
    const { captureSeedBaseline } = await import("@/lib/admin/seedDiagnostic");
    vi.mocked(runResidueScan).mockResolvedValueOnce([
      { check: "predates-reset", collection: "conflicts", detail: "1 document(s) older" },
      { check: "appropriation", collection: "federalBudget", detail: "US defence account" },
    ]);
    const result = await run();
    expect(result.status).toBe("partial");
    expect(result.readiness.status).toBe("blocked");
    expect(result.readiness.residueViolations).toEqual([
      "predates-reset conflicts: 1 document(s) older",
      "appropriation federalBudget: US defence account",
    ]);
    expect(captureSeedBaseline).not.toHaveBeenCalled();
    expect(closeUpdate().$set["resetRun.residueViolations"]).toBe(2);
    expect(closeUpdate().$set["resetRun.failures"]).toEqual([
      { phase: "residue", name: "predates-reset", error: expect.stringContaining("conflicts") },
      { phase: "residue", name: "appropriation", error: expect.stringContaining("federalBudget") },
    ]);
    const lastReset = db.collectionMocks.gameConfig.updateOne.mock.calls.at(-1)?.[1] as {
      $set: { lastReset: { residueViolations: number; status: string } };
    };
    expect(lastReset.$set.lastReset).toMatchObject({ status: "partial", residueViolations: 2 });
  });

  it("treats a residue scan that throws as a violation, never as a pass", async () => {
    const { runResidueScan } = await import("@/lib/admin/resetContract/residueScan");
    vi.mocked(runResidueScan).mockRejectedValueOnce(new Error("cursor died"));
    const result = await run();
    expect(result.status).toBe("partial");
    expect(result.readiness.residueViolations).toEqual(["residue scan failed: cursor died"]);
  });

  it("records critical checks as partial readiness, skips baseline and remains sealed", async () => {
    const { runSeedDiagnostic, captureSeedBaseline } = await import("@/lib/admin/seedDiagnostic");
    const { enableMaintenanceMode } = await import("@/lib/maintenanceStatus");
    const check: SeedDiagnosticReport["checks"][number] = {
      id: "partyRoster.RU",
      scope: "RU",
      metric: "starting parties",
      expected: 1,
      actual: 0,
      severity: "critical",
      note: "missing authored roster",
    };
    vi.mocked(runSeedDiagnostic).mockResolvedValue({
      _id: new ObjectId(),
      ranAt: new Date("2026-09-30"),
      mode: "conformance",
      trigger: "post-reset",
      preset: "1953-default",
      turn: 1,
      calendarTurn: 1,
      summary: { ok: 489, warn: 83, critical: 1 },
      checks: [check],
    });
    const result = await run();
    expect(result.status).toBe("partial");
    expect(result.readiness).toEqual({
      status: "blocked",
      criticalChecks: [check],
      baselineCaptured: false,
      residueViolations: [],
    });
    expect(captureSeedBaseline).not.toHaveBeenCalled();
    expect(closeUpdate().$set["resetRun.status"]).toBe("partial");
    expect(closeUpdate().$set["resetRun.failures"]).toEqual([
      { phase: "audit", name: check.id, error: expect.stringContaining("missing authored roster") },
    ]);
    expect(enableMaintenanceMode).toHaveBeenLastCalledWith(
      db,
      expect.objectContaining({ enabledBy: "arlebina" })
    );
  });

  it.each(["diagnostic", "baseline"])("blocks readiness when %s execution fails", async (phase) => {
    const { runSeedDiagnostic, captureSeedBaseline } = await import("@/lib/admin/seedDiagnostic");
    if (phase === "diagnostic")
      vi.mocked(runSeedDiagnostic).mockRejectedValue(new Error("audit unavailable"));
    else vi.mocked(captureSeedBaseline).mockRejectedValue(new Error("audit unavailable"));
    const result = await run();
    expect(result.status).toBe("partial");
    expect(result.readiness).toEqual({
      status: "blocked",
      criticalChecks: [],
      baselineCaptured: false,
      residueViolations: [],
      error: "audit unavailable",
    });
    expect(closeUpdate().$set["resetRun.status"]).toBe("partial");
    expect(closeUpdate().$set["resetRun.failures"]).toEqual([
      { phase: "audit", name: "seedDiagnostic", error: "audit unavailable" },
    ]);
  });

  it("does not claim a skipped audit as healthy", async () => {
    const { resetAndBootstrapGameWorld } = await import("./resetAndBootstrapGameWorld");
    const { runSeedDiagnostic, captureSeedBaseline } = await import("@/lib/admin/seedDiagnostic");
    const result = await resetAndBootstrapGameWorld({
      db: db as never,
      preset: "1953-default",
      skipDiagnostic: true,
    });
    expect(result.status).toBe("succeeded");
    expect(result.readiness).toEqual({
      status: "not-checked",
      criticalChecks: [],
      baselineCaptured: false,
      residueViolations: [],
    });
    expect(runSeedDiagnostic).not.toHaveBeenCalled();
    expect(captureSeedBaseline).not.toHaveBeenCalled();
  });

  it("threads the run record into the build phase so its blocks can be contained", async () => {
    const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
    vi.mocked(bootstrapGameWorld).mockImplementation((async (opts: {
      run?: { step: (p: string, n: string, fn: () => Promise<unknown>) => Promise<unknown> };
    }) => {
      await opts.run?.step("build", "seedUnions", async () => {
        throw new Error("unions died");
      });
      return {};
    }) as never);

    await run();

    expect(closeUpdate().$set["resetRun.status"]).toBe("partial");
    expect(closeUpdate().$set["resetRun.failures"]).toEqual([
      { phase: "build", name: "seedUnions", error: "unions died" },
    ]);
  });

  it("degrades to partial and skips the baseline when finalize is contained", async () => {
    // A contained failure means the world is knowingly incomplete. Capturing a
    // baseline from it would make every future drift check compare against a
    // broken reference.
    const { finalizeResetGameWorld } = await import("@/lib/admin/finalizeResetGameWorld");
    const { captureSeedBaseline } = await import("@/lib/admin/seedDiagnostic");
    vi.mocked(finalizeResetGameWorld).mockRejectedValue(new Error("finalize died"));

    await run();

    expect(closeUpdate().$set["resetRun.status"]).toBe("partial");
    expect(closeUpdate().$set["resetRun.failures"]).toEqual([
      { phase: "finalize", name: "finalizeResetGameWorld", error: "finalize died" },
    ]);
    expect(captureSeedBaseline).not.toHaveBeenCalled();
  });

  it("announces a PARTIAL outcome in the logs the admin is watching", async () => {
    // The status reaches the audit row either way; this is about the operator
    // seeing it live rather than discovering it later in the admin log.
    const { finalizeResetGameWorld } = await import("@/lib/admin/finalizeResetGameWorld");
    vi.mocked(finalizeResetGameWorld).mockRejectedValue(new Error("finalize died"));

    const result = await run();
    const logs = (result as unknown as { logs: string[] }).logs.join(" | ");

    expect(logs).toContain("finalizeResetGameWorld");
    expect(logs).toContain("PARTIAL");
    expect(logs).toContain("no seed baseline was captured");
  });
});

describe("build-phase containment boundary", () => {
  it("leaves the structural steps unwrapped, so they still abort", async () => {
    // A world without these is not a world. Containing them would let the rest
    // of the build seed on top of the damage and then report `partial`, which
    // reads as "mostly fine" — the opposite of the truth.
    const fs = await import("fs");
    const path = await import("path");
    const src = fs.readFileSync(
      path.join(process.cwd(), "src", "lib", "admin", "bootstrapGameWorld.ts"),
      "utf8"
    );

    for (const structural of [
      "await seedAllCountryData(",
      "await initializeGameState(",
      'commandEconomyEnabledBy: "system:bootstrap"',
    ]) {
      const idx = src.indexOf(structural);
      expect(idx, `${structural} not found — update this test, do not delete it`).toBeGreaterThan(
        -1
      );
      const lineStart = src.lastIndexOf("\n", idx);
      expect(src.slice(lineStart, idx), `${structural} must not be contained`).not.toContain(
        "guarded("
      );
    }
  });

  it("does contain the recoverable blocks", async () => {
    // The other half: if these lost their containment the run would abort on a
    // seeder failure again, silently undoing the whole point.
    const fs = await import("fs");
    const path = await import("path");
    const src = fs.readFileSync(
      path.join(process.cwd(), "src", "lib", "admin", "bootstrapGameWorld.ts"),
      "utf8"
    );
    for (const name of [
      "seedForex",
      "seedUnions",
      "reconcileCommandEconomySoes",
      "seedSovereignBondInstruments",
      "electionBattery",
      "spawnFoundingElections",
    ]) {
      expect(src, `${name} is no longer contained`).toContain(`guarded("${name}"`);
    }
  });
});
