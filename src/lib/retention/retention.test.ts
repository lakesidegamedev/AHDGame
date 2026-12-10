import { describe, it, expect, beforeEach, vi } from "vitest";
import { TX_TTL_TURNS } from "@/lib/db/types/financialTxLog";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { RetentionMode } from "./policy";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/r2", () => ({ isR2ArchiveEnabled: vi.fn(() => true) }));
vi.mock("./archive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./archive")>()),
  archiveDocs: vi.fn(
    async (params: { onArchivedBatch?: (rows: Record<string, unknown>[]) => Promise<void> }) => {
      await params.onArchivedBatch?.([{ _id: "archived", turn: 1 }]);
      return { archivedCount: 9, parts: 1, bytes: 10, keys: ["k"] };
    }
  ),
}));

import { getDb } from "@/lib/mongodb";
import { isR2ArchiveEnabled } from "@/lib/r2";
import { archiveDocs } from "./archive";
import { runRetention } from "./retention";

let db: MockDb;

function withCurrentTurn(turn: number) {
  db.collection("gameState").findOne = vi.fn().mockResolvedValue({ currentTurn: turn });
}

beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  (getDb as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(db);
  (isR2ArchiveEnabled as unknown as ReturnType<typeof vi.fn>).mockReturnValue(true);
  withCurrentTurn(1009);
});

describe("runRetention — dry run", () => {
  it("performs NO writes and returns a manifest", async () => {
    const col = db.collection("financialTxLog");
    col.countDocuments = vi.fn().mockResolvedValue(100);

    const summary = await runRetention({ dryRun: true, collections: ["financialTxLog"] });

    expect(summary.dryRun).toBe(true);
    expect(col.deleteMany).not.toHaveBeenCalled();
    expect(archiveDocs).not.toHaveBeenCalled();
    const r = summary.results[0];
    expect(r.cutoff).toBe(1009 - TX_TTL_TURNS);
    expect(r.wouldDelete).toBe(100);
  });
});

describe("runRetention — guard exclusion", () => {
  it("selects only bounded eligible IDs and rechecks just the archived batch", async () => {
    const col = db.collection("corporationHistory");
    col.aggregate
      .mockReturnValueOnce({
        toArray: async () => [
          { candidates: [{ _id: "archived" }], counts: [{ old: 10, protected: 2 }] },
        ],
      })
      .mockReturnValueOnce({ toArray: async () => [{ _id: "archived" }] });
    col.deleteMany.mockResolvedValue({ deletedCount: 1 });

    const result = await runRetention({ dryRun: false, collections: ["corporationHistory"] });

    expect(result.results[0]).toMatchObject({
      matchCount: 10,
      guardProtectedCount: 2,
      wouldDelete: 1,
      deletedCount: 1,
    });
    expect(col.aggregate).toHaveBeenCalledTimes(2);
    expect(col.aggregate.mock.calls[0][0]).toContainEqual(
      expect.objectContaining({ $setWindowFields: expect.any(Object) })
    );
    expect(col.aggregate.mock.calls[1][0][0]).toEqual({ $match: { _id: { $in: ["archived"] } } });
    expect(archiveDocs).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRows: 60_000,
        filter: { $and: [{ turn: { $lt: 841 } }, { _id: { $in: ["archived"] } }] },
      })
    );
    expect(col.deleteMany).toHaveBeenCalledOnce();
  });
});

describe("runRetention — downsample", () => {
  it("deletes only rows NOT congruent to keep-every-K", async () => {
    const col = db.collection("orgRegLedger");
    col.countDocuments = vi.fn().mockResolvedValue(1000);
    col.deleteMany = vi.fn().mockResolvedValue({ deletedCount: 800 });

    const summary = await runRetention({ dryRun: false, collections: ["orgRegLedger"] });

    const filter = col.deleteMany.mock.calls[0][0] as Record<string, unknown>;
    const and = filter.$and as Record<string, unknown>[];
    const expr = and.find((c) => "$expr" in c) as { $expr: { $ne: unknown[] } };
    expect(expr.$expr.$ne).toBeDefined();
    // downsample archives the FULL old window (recoverable), not just the deleted subset
    expect(summary.results[0].mode).toBe(RetentionMode.DOWNSAMPLE);
    expect(archiveDocs).toHaveBeenCalledTimes(1);
  });
});

describe("runRetention — indexFundTransactions null-turn fallback", () => {
  it("uses a createdAt fallback in the old-row filter", async () => {
    const col = db.collection("indexFundTransactions");
    const seen: unknown[] = [];
    col.countDocuments = vi.fn().mockImplementation((f: unknown) => {
      seen.push(f);
      return Promise.resolve(5);
    });

    await runRetention({ dryRun: true, collections: ["indexFundTransactions"] });

    const base = seen[0] as Record<string, unknown>;
    expect(base.$or).toBeDefined();
    const orClauses = base.$or as Record<string, unknown>[];
    const hasCreatedAt = JSON.stringify(orClauses).includes("createdAt");
    expect(hasCreatedAt).toBe(true);
  });
});

describe("runRetention — fast-mode cadence", () => {
  it("sizes the timestamp fallback window at 30-minute turns", async () => {
    db.collection("gameState").findOne = vi
      .fn()
      .mockResolvedValue({ currentTurn: 1009, fastMode: true });
    const col = db.collection("indexFundTransactions");
    const seen: Record<string, unknown>[] = [];
    col.countDocuments = vi.fn().mockImplementation((f: Record<string, unknown>) => {
      seen.push(f);
      return Promise.resolve(0);
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-22T12:00:00Z"));
    try {
      await runRetention({ dryRun: true, collections: ["indexFundTransactions"] });
    } finally {
      vi.useRealTimers();
    }

    const fallback = (seen[0].$or as Record<string, unknown>[])[1] as {
      $and: Record<string, { $lt?: Date }>[];
    };
    const cutoffDate = fallback.$and[1].createdAt.$lt as Date;
    // TX_TTL_TURNS (720) x 30 min = 360 h before now
    expect(cutoffDate.toISOString()).toBe("2026-10-07T12:00:00.000Z");
  });
});

it("can suspend action log pruning without affecting other retention policies", async () => {
  vi.stubEnv("ACTION_LOG_RETENTION_ENABLED", "0");
  try {
    const summary = await runRetention({ dryRun: false, collections: ["actionLogs"] });
    expect(summary.results[0].skipped).toBe("action-log-prune-disabled");
    expect(archiveDocs).not.toHaveBeenCalled();
    expect(db.collection("actionLogs").deleteMany).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

describe("research telemetry retention", () => {
  it("prunes both panels one day past the export span cap", async () => {
    const { RETENTION_POLICIES } = await import("./policy");
    for (const name of ["countryTurnTelemetry", "securityTelemetry"]) {
      const policy = RETENTION_POLICIES.find((p) => p.collection === name);
      expect(policy?.mode).toBe(RetentionMode.ARCHIVE_DELETE);
      expect(policy?.windowTurns).toBe(504);
    }
    const col = db.collection("securityTelemetry");
    col.countDocuments = vi.fn().mockResolvedValue(3);
    const summary = await runRetention({ dryRun: true, collections: ["securityTelemetry"] });
    expect(summary.results[0]).toMatchObject({ cutoff: 1009 - 504, wouldDelete: 3 });
  });
});

describe("bounded execution safeguards", () => {
  it("skips destructive work while a turn is processing", async () => {
    db.collection("gameState").findOne = vi.fn().mockResolvedValue({
      currentTurn: 3000,
      isProcessing: true,
    });
    const result = await runRetention({ dryRun: false, collections: ["analyticsRecords"] });
    expect(result.results[0]).toMatchObject({ skipped: "turn-processing", cutoff: 840 });
    expect(db.collection("analyticsRecords").countDocuments).not.toHaveBeenCalled();
    expect(archiveDocs).not.toHaveBeenCalled();
  });

  it("requires R2 before deleting an eligible batch", async () => {
    withCurrentTurn(3000);
    vi.mocked(isR2ArchiveEnabled).mockReturnValue(false);
    const col = db.collection("analyticsRecords");
    col.countDocuments = vi.fn().mockResolvedValue(1);
    const result = await runRetention({ dryRun: false, collections: ["analyticsRecords"] });
    expect(result.results[0]).toMatchObject({
      wouldDelete: 1,
      error: expect.stringContaining("R2"),
    });
    expect(archiveDocs).not.toHaveBeenCalled();
    expect(col.deleteMany).not.toHaveBeenCalled();
  });
});

describe("primary snapshot retention", () => {
  it.each([
    [undefined, 90],
    ["30", 30],
    ["0", 90],
  ])("applies the recordedAt cutoff for the configured window %s", async (config, days) => {
    vi.stubEnv("PRIMARY_SNAPSHOT_RETENTION_DAYS", config);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
    try {
      const col = db.collection("primarySnapshots");
      col.countDocuments = vi.fn().mockResolvedValue(1);
      const cutoff = new Date(Date.now() - days * 86_400_000);
      const result = await runRetention({ collections: ["primarySnapshots"] });
      expect(result.results[0]).toMatchObject({
        cutoff: cutoff.getTime(),
        cutoffUnit: "epoch-ms",
        wouldDelete: 1,
      });
      expect(col.countDocuments).toHaveBeenCalledWith(
        { recordedAt: { $lt: cutoff } },
        expect.objectContaining({ limit: expect.any(Number) })
      );
    } finally {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
});
