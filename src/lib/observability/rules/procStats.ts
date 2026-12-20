/**
 * Project Svelte resource floor budgets and pure ProcStats evaluation rules.
 * Kept side-effect free so both the runtime API and CLI reporting share one definition.
 */

export const MIB = 1024 * 1024;

export interface SvelteResourceFloor {
  webSteadyRssMb: number;
  webCeilingRssMb: number;
  webSteadyHeapMb: number;
  webCeilingHeapMb: number;
  workerTurnPeakRssMb: number;
  workerCeilingRssMb: number;
  eagerClientSourceBytes: number;
  maxClientChunkBytes: number;
  totalClientChunksBytes: number;
  publicAssetsMb: number;
}

export const SVELTE_RESOURCE_FLOOR: SvelteResourceFloor = {
  webSteadyRssMb: 512,
  webCeilingRssMb: 768,
  webSteadyHeapMb: 256,
  webCeilingHeapMb: 384,
  workerTurnPeakRssMb: 512,
  workerCeilingRssMb: 1024,
  eagerClientSourceBytes: 250_000,
  maxClientChunkBytes: 512 * 1024,
  totalClientChunksBytes: 12 * 1024 * 1024,
  publicAssetsMb: 25,
};

export type ProcStatsBudgetStatus = "ok" | "above-target" | "over-ceiling";

export interface ProcStatsBudgetEvaluation {
  status: ProcStatsBudgetStatus;
  warnings: string[];
  breaches: string[];
}

export interface TurnDeltaSample {
  turn: number;
  beforeBytes: number;
  afterBytes: number;
  deltaBytes: number;
  durationMs: number;
  rssBytes?: number;
  at: number;
}

export interface TurnDeltaSummary {
  sampleCount: number;
  latestTurn: number | null;
  meanDeltaMb: number;
  maxDeltaMb: number;
  maxRssMb: number | null;
  meanDurationMs: number;
}

export function bytesToMb(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes < 0) return 0;
  return Math.round((bytes / MIB) * 10) / 10;
}

export function evaluateProcStatsBudget(
  metrics: { rssMb: number; heapUsedMb: number },
  floor: Pick<
    SvelteResourceFloor,
    "webSteadyRssMb" | "webCeilingRssMb" | "webSteadyHeapMb" | "webCeilingHeapMb"
  > = SVELTE_RESOURCE_FLOOR
): ProcStatsBudgetEvaluation {
  const warnings: string[] = [];
  const breaches: string[] = [];

  if (metrics.rssMb > floor.webCeilingRssMb) {
    breaches.push(`rss ${metrics.rssMb} MiB > ceiling ${floor.webCeilingRssMb} MiB`);
  } else if (metrics.rssMb > floor.webSteadyRssMb) {
    warnings.push(`rss ${metrics.rssMb} MiB > target ${floor.webSteadyRssMb} MiB`);
  }

  if (metrics.heapUsedMb > floor.webCeilingHeapMb) {
    breaches.push(`heapUsed ${metrics.heapUsedMb} MiB > ceiling ${floor.webCeilingHeapMb} MiB`);
  } else if (metrics.heapUsedMb > floor.webSteadyHeapMb) {
    warnings.push(`heapUsed ${metrics.heapUsedMb} MiB > target ${floor.webSteadyHeapMb} MiB`);
  }

  const status: ProcStatsBudgetStatus =
    breaches.length > 0 ? "over-ceiling" : warnings.length > 0 ? "above-target" : "ok";

  return { status, warnings, breaches };
}

export function summarizeTurnDeltas(deltas: readonly TurnDeltaSample[]): TurnDeltaSummary {
  if (deltas.length === 0) {
    return {
      sampleCount: 0,
      latestTurn: null,
      meanDeltaMb: 0,
      maxDeltaMb: 0,
      maxRssMb: null,
      meanDurationMs: 0,
    };
  }

  let sumDelta = 0;
  let maxDelta = Number.NEGATIVE_INFINITY;
  let maxRss = -1;
  let sumDuration = 0;

  for (const item of deltas) {
    sumDelta += item.deltaBytes;
    if (item.deltaBytes > maxDelta) maxDelta = item.deltaBytes;
    if (typeof item.rssBytes === "number" && item.rssBytes > maxRss) maxRss = item.rssBytes;
    sumDuration += item.durationMs;
  }

  return {
    sampleCount: deltas.length,
    latestTurn: deltas[0]?.turn ?? null,
    meanDeltaMb: Math.round((sumDelta / deltas.length / MIB) * 10) / 10,
    maxDeltaMb: Math.round((maxDelta / MIB) * 10) / 10,
    maxRssMb: maxRss >= 0 ? bytesToMb(maxRss) : null,
    meanDurationMs: Math.round(sumDuration / deltas.length),
  };
}
