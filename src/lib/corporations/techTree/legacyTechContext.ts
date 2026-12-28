import type { Db } from "mongodb";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  resolveLegacyTechContext,
  resolveLegacyTechMode,
  type LegacyTechContext,
  type LegacyTechMode,
} from "@/lib/techTree/rules/legacyTech";

const LEGACY_MODE_TTL_MS = 60_000;
const legacyModeCache = createDbScopedCache<{
  expiresAt: number;
  promise: Promise<LegacyTechMode>;
}>();
const startingYearCache = createDbScopedCache<{ expiresAt: number; promise: Promise<number> }>();

/** Read `gameConfig.legacyTechMode`: "baseline", or "off" when absent or anything else. */
export async function loadLegacyTechMode(db: Db): Promise<LegacyTechMode> {
  const now = Date.now();
  const cached = legacyModeCache.peek(db);
  if (cached && cached.expiresAt > now) return cached.promise;

  const promise = gameConfigCollection<{ _id: string; legacyTechMode?: unknown }>(db)
    .findOne({ _id: "default" }, { projection: { legacyTechMode: 1 } })
    .then((cfg) => resolveLegacyTechMode(cfg?.legacyTechMode))
    .catch((err) => {
      if (legacyModeCache.peek(db)?.promise === promise) legacyModeCache.delete(db);
      throw err;
    });
  legacyModeCache.set(db, { expiresAt: now + LEGACY_MODE_TTL_MS, promise });
  return promise;
}

async function loadStartingYear(db: Db): Promise<number> {
  const now = Date.now();
  const cached = startingYearCache.peek(db);
  if (cached && cached.expiresAt > now) return cached.promise;

  const promise = gameStateCollection(db)
    .findOne({ _id: "current" }, { projection: { startingYear: 1 } })
    .then((state) => state?.startingYear ?? STARTING_YEAR)
    .catch((err) => {
      if (startingYearCache.peek(db)?.promise === promise) startingYearCache.delete(db);
      throw err;
    });
  startingYearCache.set(db, { expiresAt: now + LEGACY_MODE_TTL_MS, promise });
  return promise;
}

/**
 * The era context every tech effect aggregation needs: the world's starting
 * year and how pre-start-decade nodes count. Pass a `startingYear` the caller
 * already has to skip the game state read for it.
 */
export async function loadLegacyTechContext(
  db: Db,
  known: { startingYear?: number } = {}
): Promise<LegacyTechContext> {
  const [mode, startingYear] = await Promise.all([
    loadLegacyTechMode(db),
    known.startingYear != null ? Promise.resolve(known.startingYear) : loadStartingYear(db),
  ]);
  return resolveLegacyTechContext({
    startingYear,
    mode,
  });
}
