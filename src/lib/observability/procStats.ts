import * as v8 from "node:v8";
import {
  captureHeapSpaceStats,
  getRecentTurnDeltas,
  type HeapSpaceStat,
  type TurnHeapDelta,
} from "@/lib/observability/heapWatchdog";
import {
  bytesToMb,
  evaluateProcStatsBudget,
  summarizeTurnDeltas,
  SVELTE_RESOURCE_FLOOR,
  type ProcStatsBudgetEvaluation,
  type TurnDeltaSummary,
} from "@/lib/observability/rules/procStats";

export interface ProcStatsSnapshot {
  capturedAt: string;
  runtime: {
    nodeVersion: string;
    platform: string;
    arch: string;
    pid: number;
    uptimeSec: number;
  };
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    externalBytes: number;
    arrayBuffersBytes: number;
    heapSizeLimitBytes: number;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
    arrayBuffersMb: number;
    heapSizeLimitMb: number;
    heapUsedPct: number;
  };
  spaces: Array<
    HeapSpaceStat & {
      sizeMb: number;
      usedMb: number;
    }
  >;
  turns: {
    summary: TurnDeltaSummary;
    recent: TurnHeapDelta[];
  };
  floor: {
    targetRssMb: number;
    ceilingRssMb: number;
    targetHeapMb: number;
    ceilingHeapMb: number;
  };
  budget: ProcStatsBudgetEvaluation;
}

export interface ProcStatsDeps {
  getMemoryUsage?: () => NodeJS.MemoryUsage;
  getHeapStatistics?: () => { heap_size_limit: number };
  getHeapSpaceStatistics?: () => v8.HeapSpaceInfo[];
  getRecentTurnDeltas?: () => TurnHeapDelta[];
  getUptimeSec?: () => number;
  getPid?: () => number;
  getNowIso?: () => string;
}

/**
 * Collect runtime memory, V8 heap spaces, recent turn deltas, and floor budget
 * evaluation for admin diagnostics and ProcStats baselines.
 */
export function collectProcStats(deps: ProcStatsDeps = {}): ProcStatsSnapshot {
  const mem = (deps.getMemoryUsage ?? (() => process.memoryUsage()))();
  const heapStats = (deps.getHeapStatistics ?? (() => v8.getHeapStatistics()))();
  const spacesRaw = captureHeapSpaceStats({
    getHeapSpaceStatistics: deps.getHeapSpaceStatistics,
  });
  const recentTurns = (deps.getRecentTurnDeltas ?? getRecentTurnDeltas)();
  const uptimeSec = Math.round((deps.getUptimeSec ?? (() => process.uptime()))());

  const rssMb = bytesToMb(mem.rss);
  const heapUsedMb = bytesToMb(mem.heapUsed);
  const heapSizeLimitBytes = heapStats.heap_size_limit;
  const heapUsedPct =
    heapSizeLimitBytes > 0 ? Math.round((mem.heapUsed / heapSizeLimitBytes) * 1000) / 10 : 0;

  return {
    capturedAt: (deps.getNowIso ?? (() => new Date().toISOString()))(),
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      pid: (deps.getPid ?? (() => process.pid))(),
      uptimeSec,
    },
    memory: {
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      externalBytes: mem.external,
      arrayBuffersBytes: mem.arrayBuffers,
      heapSizeLimitBytes,
      rssMb,
      heapUsedMb,
      heapTotalMb: bytesToMb(mem.heapTotal),
      externalMb: bytesToMb(mem.external),
      arrayBuffersMb: bytesToMb(mem.arrayBuffers),
      heapSizeLimitMb: bytesToMb(heapSizeLimitBytes),
      heapUsedPct,
    },
    spaces: spacesRaw.map((space) => ({
      ...space,
      sizeMb: bytesToMb(space.sizeBytes),
      usedMb: bytesToMb(space.usedBytes),
    })),
    turns: {
      summary: summarizeTurnDeltas(recentTurns),
      recent: recentTurns,
    },
    floor: {
      targetRssMb: SVELTE_RESOURCE_FLOOR.webSteadyRssMb,
      ceilingRssMb: SVELTE_RESOURCE_FLOOR.webCeilingRssMb,
      targetHeapMb: SVELTE_RESOURCE_FLOOR.webSteadyHeapMb,
      ceilingHeapMb: SVELTE_RESOURCE_FLOOR.webCeilingHeapMb,
    },
    budget: evaluateProcStatsBudget({ rssMb, heapUsedMb }),
  };
}
