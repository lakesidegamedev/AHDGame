import { describe, expect, it } from "vitest";
import { collectProcStats } from "./procStats";
import { evaluateProcStatsBudget, summarizeTurnDeltas } from "./rules/procStats";

const MIB = 1024 * 1024;

describe("procStats rules", () => {
  it("evaluates ok, above-target, and over-ceiling budgets", () => {
    expect(evaluateProcStatsBudget({ rssMb: 320, heapUsedMb: 140 })).toEqual({
      status: "ok",
      warnings: [],
      breaches: [],
    });

    expect(evaluateProcStatsBudget({ rssMb: 600, heapUsedMb: 200 })).toEqual({
      status: "above-target",
      warnings: ["rss 600 MiB > target 512 MiB"],
      breaches: [],
    });

    expect(evaluateProcStatsBudget({ rssMb: 820, heapUsedMb: 400 })).toEqual({
      status: "over-ceiling",
      warnings: [],
      breaches: ["rss 820 MiB > ceiling 768 MiB", "heapUsed 400 MiB > ceiling 384 MiB"],
    });
  });

  it("summarizes empty and populated turn deltas", () => {
    expect(summarizeTurnDeltas([])).toEqual({
      sampleCount: 0,
      latestTurn: null,
      meanDeltaMb: 0,
      maxDeltaMb: 0,
      maxRssMb: null,
      meanDurationMs: 0,
    });

    const summary = summarizeTurnDeltas([
      {
        turn: 12,
        beforeBytes: 100 * MIB,
        afterBytes: 130 * MIB,
        deltaBytes: 30 * MIB,
        durationMs: 4000,
        rssBytes: 420 * MIB,
        at: 1000,
      },
      {
        turn: 11,
        beforeBytes: 90 * MIB,
        afterBytes: 100 * MIB,
        deltaBytes: 10 * MIB,
        durationMs: 2000,
        rssBytes: 380 * MIB,
        at: 500,
      },
    ]);

    expect(summary).toEqual({
      sampleCount: 2,
      latestTurn: 12,
      meanDeltaMb: 20,
      maxDeltaMb: 30,
      maxRssMb: 420,
      meanDurationMs: 3000,
    });
  });
});

describe("collectProcStats", () => {
  it("builds a complete memory and turn snapshot from injected readings", () => {
    const snapshot = collectProcStats({
      getNowIso: () => "2026-12-20T22:30:00.000Z",
      getPid: () => 4321,
      getUptimeSec: () => 95.4,
      getMemoryUsage: () => ({
        rss: 300 * MIB,
        heapUsed: 150 * MIB,
        heapTotal: 200 * MIB,
        external: 12 * MIB,
        arrayBuffers: 4 * MIB,
      }),
      getHeapStatistics: () => ({ heap_size_limit: 1024 * MIB }),
      getHeapSpaceStatistics: () => [
        {
          space_name: "old_space",
          space_size: 120 * MIB,
          space_used_size: 90 * MIB,
          space_available_size: 30 * MIB,
          physical_space_size: 120 * MIB,
        },
      ],
      getRecentTurnDeltas: () => [],
    });

    expect(snapshot.capturedAt).toBe("2026-12-20T22:30:00.000Z");
    expect(snapshot.runtime.pid).toBe(4321);
    expect(snapshot.runtime.uptimeSec).toBe(95);
    expect(snapshot.memory.rssMb).toBe(300);
    expect(snapshot.memory.heapUsedMb).toBe(150);
    expect(snapshot.memory.heapUsedPct).toBeCloseTo(14.6, 1);
    expect(snapshot.spaces).toHaveLength(1);
    expect(snapshot.spaces[0]?.usedMb).toBe(90);
    expect(snapshot.budget.status).toBe("ok");
  });
});
