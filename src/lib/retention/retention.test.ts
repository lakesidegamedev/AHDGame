import { describe, it, expect, beforeEach, vi } from "vitest";
import { TX_TTL_TURNS } from "@/lib/db/types/financialTxLog";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { RetentionMode } from "./policy";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/r2", () => ({ isR2ArchiveEnabled: vi.fn(() => true) }));
vi.mock("./archive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./archive")>()),
  archiveDocs: vi.fn(async (params: Parameters<typeof archiveDocs>[0]) => {
    await params.onVerifiedPart?.("k", 9);
    await params.onArchivedBatch?.([{ _id: "archived", turn: 1 }], "k");
    return { archivedCount: 9, parts: 1, bytes: 10, keys: ["k"] };
  }),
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

describe("runRetention dry run", () => {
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

describe("runRetention guard exclusion", () => {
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

describe("runRetention downsample", () => {
  it("previews the transition without establishing it in dry run or without an archive", async () => {
    const options = { collections: ["orgRegLedger"], compact: true };
    const states = db.collection("retentionDownsampleStates");
    const command = vi.fn();
    Object.assign(db, { command });
    const preview = await runRetention(options);
    expect(preview.results[0]).toMatchObject({ protectedBeforeTurn: 937, wouldArchive: 0 });
    expect(preview.results[0].error).toBeUndefined();

    vi.mocked(isR2ArchiveEnabled).mockReturnValue(false);
    const refused = await runRetention({ ...options, dryRun: false });
    expect(refused.results[0].error).toContain("Private R2 retention bucket");
    expect(states.findOneAndUpdate).not.toHaveBeenCalled();
    expect(archiveDocs).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
  });

  it("reports an explicit downsample compaction failure", async () => {
    const states = db.collection("retentionDownsampleStates");
    states.findOneAndUpdate.mockResolvedValue({ protectedBeforeTurn: 937, keepEveryK: 6 });
    const command = vi.fn().mockRejectedValue(new Error("compact rejected"));
    Object.assign(db, { command });
    const result = await runRetention({
      dryRun: false,
      collections: ["orgRegLedger"],
      compact: true,
    });
    expect(command).toHaveBeenCalledExactlyOnceWith({ compact: "orgRegLedger" });
    expect(result.results[0]).toMatchObject({ compacted: false, error: "compact rejected" });
  });
});

it("keeps archive and deletion progress when explicit compaction fails and can retry it", async () => {
  const command = vi
    .fn()
    .mockRejectedValueOnce(new Error("compact rejected"))
    .mockResolvedValue({ ok: 1 });
  Object.assign(db, { command });
  const col = db.collection("financialTxLog");
  col.countDocuments.mockResolvedValue(9);
  col.deleteMany.mockResolvedValue({ deletedCount: 1 });
  const options = { dryRun: false, collections: ["financialTxLog"], compact: true };
  const first = await runRetention(options);
  expect(first.results[0]).toMatchObject({
    archivedCount: 9,
    archiveKeys: ["k"],
    deletedCount: 1,
    compacted: false,
    error: "compact rejected",
  });
  const retry = await runRetention(options);
  expect(retry.results[0].compacted).toBe(true);
  expect(retry.results[0].error).toBeUndefined();
});

describe("runRetention indexFundTransactions null-turn fallback", () => {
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

describe("runRetention fast-mode cadence", () => {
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
