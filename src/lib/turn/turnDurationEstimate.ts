import type { GameState } from "@/lib/db/types/gameState";
import { getDb } from "@/lib/mongodb";
import { turnLogsCollection } from "@/lib/db/repositories/turnLogs";
import { buildCompletedTurnFilter } from "@/lib/turn/turnLogQueries";

/** How many recent completed turns the estimate learns from. */
export const TURN_ESTIMATE_SAMPLE = 12;
export const TURN_ESTIMATE_MIN_MS = 1_000;
export const TURN_ESTIMATE_MAX_MS = 20 * 60_000;
const TURN_ESTIMATE_CACHE_MS = 30_000;

type EstimateGameState = Pick<
  GameState,
  "currentTurn" | "iteration" | "singleplayerTurnMetrics"
>;

let cached: { key: string; value: number | null; expiresAt: number } | null = null;

function clamp(value: number): number {
  return Math.min(TURN_ESTIMATE_MAX_MS, Math.max(TURN_ESTIMATE_MIN_MS, Math.round(value)));
}

/**
 * Median of recent successful turn durations. Median resists one slow
 * migration or backfill turn without ignoring the typical run.
 */
export function estimateTurnDurationMs(
  logs: ReadonlyArray<{ durationMs?: unknown; success?: unknown }>
): number | null {
  const samples = logs
    .filter((log) => log.success === true)
    .map((log) => log.durationMs)
    .filter(
      (value): value is number =>
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= TURN_ESTIMATE_MIN_MS &&
        value <= TURN_ESTIMATE_MAX_MS
    );
  if (samples.length === 0) return null;
  samples.sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  const median =
    samples.length % 2 === 0 ? (samples[mid - 1]! + samples[mid]!) / 2 : samples[mid]!;
  return clamp(median);
}

export function resetTurnDurationEstimateCache(): void {
  cached = null;
}

/**
 * Server-side estimate shown before a turn runs and used by the countdown
 * ring while it runs. Singleplayer has one recorded duration; multiplayer
 * reads the last successful turn logs for the current world iteration.
 */
export async function getEstimatedTurnDurationMs(
  gameState: EstimateGameState
): Promise<number | null> {
  const lastSingleplayer = gameState.singleplayerTurnMetrics?.durationMs;
  if (
    typeof lastSingleplayer === "number" &&
    Number.isFinite(lastSingleplayer) &&
    lastSingleplayer >= TURN_ESTIMATE_MIN_MS &&
    lastSingleplayer <= TURN_ESTIMATE_MAX_MS
  ) {
    return clamp(lastSingleplayer);
  }

  const key = `${gameState.iteration?.type ?? ""}:${gameState.iteration?.number ?? 0}:${gameState.currentTurn}`;
  const now = Date.now();
  if (cached && cached.key === key && cached.expiresAt > now) return cached.value;

  let value: number | null = null;
  try {
    const db = await getDb();
    const logs = await turnLogsCollection(db)
      .find(buildCompletedTurnFilter(gameState as GameState), {
        projection: { durationMs: 1, success: 1 },
      })
      .sort({ createdAt: -1 })
      .limit(TURN_ESTIMATE_SAMPLE)
      .toArray();
    value = estimateTurnDurationMs(logs);
  } catch {
    value = null;
  }
  cached = { key, value, expiresAt: now + TURN_ESTIMATE_CACHE_MS };
  return value;
}
