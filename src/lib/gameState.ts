import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getGameStateCollection } from "@/lib/db/collections";
import type { GameState } from "@/lib/db/types/gameState";

/** Pass `db` when already connected to avoid an extra collection-resolution round trip. */
export async function getGameState(db?: Db): Promise<GameState | null> {
  const collection = await getGameStateCollection(db);
  return collection.findOne({ _id: "current" });
}

/** The world-level clock/preset scalars nearly every page needs, without the rest of the document. */
export type GameStateCore = Pick<
  GameState,
  "_id" | "currentTurn" | "currentYear" | "startingYear" | "preset"
>;

const GAME_STATE_CORE_CACHE_TTL_MS = 5_000;
const gameStateCoreCache = new Map<string, { value: GameStateCore | null; expiresAt: number }>();

function getCoreCacheDbName(db: Db | undefined): string | null {
  if (!db) return null;
  const name = (db as { databaseName?: unknown }).databaseName;
  return typeof name === "string" && name.length > 0 ? name : null;
}

/**
 * Projected read of the fields a page needs to render its clock/preset.
 *
 * The current `gameState` document is tens of kilobytes (turn-phase map, audit
 * metadata, census deltas). Callers that only want the turn, the year or the
 * preset were deserialising all of it - pages like the central bank read it
 * three times per view. Use this instead of `getGameState()` unless you
 * genuinely need arbitrary fields.
 */
export async function getGameStateCore(db?: Db): Promise<GameStateCore | null> {
  const collection = await getGameStateCollection(db);
  return collection.findOne(
    { _id: "current" },
    { projection: { _id: 1, currentTurn: 1, currentYear: 1, startingYear: 1, preset: 1 } }
  );
}

/**
 * 5s TTL cached read of `GameStateCore` keyed by database name.
 * Skips caching when `db.databaseName` is empty (mock DBs).
 */
export async function getCachedGameStateCore(db?: Db): Promise<GameStateCore | null> {
  const database = db ?? (await getDb());
  const dbName = getCoreCacheDbName(database);
  const now = Date.now();
  if (dbName) {
    const cached = gameStateCoreCache.get(dbName);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }

  const value = await getGameStateCore(database);
  if (dbName) {
    gameStateCoreCache.set(dbName, {
      value,
      expiresAt: now + GAME_STATE_CORE_CACHE_TTL_MS,
    });
  }
  return value;
}

/** Clears cached `GameStateCore` entries for one database or all. */
export function invalidateGameStateCache(dbName?: string): void {
  if (dbName) {
    gameStateCoreCache.delete(dbName);
    return;
  }
  gameStateCoreCache.clear();
}

export function resetGameStateCoreCacheForTests(): void {
  gameStateCoreCache.clear();
}
