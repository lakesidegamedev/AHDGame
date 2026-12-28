import { getDb } from "@/lib/mongodb";
import { getEnabledCountryIdsFromDb } from "@/lib/countryAccess";
import type { GovernmentType } from "@/lib/constants/countries";
import { buildGovernmentTypeMap } from "@/lib/landing/governmentTypeMap";
import type { LaunchScheduleInput } from "@/lib/landing/rules/launchSchedule";
import type { RegionMode } from "@/lib/world/rp/rpModeManifest";
import { normalizeMaintenanceMode } from "@/lib/maintenanceStatus";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { countryStateCollection } from "@/lib/db/repositories/countryState";

export type LandingDataSnapshot = {
  seedYear: number;
  /** The world's in-game year now; equals `seedYear` until turns move it on. */
  currentYear: number;
  /** Active region mode ("full" or "rp" for Realpolitik Mode). */
  regionMode: RegionMode;
  playerCounts: Record<string, number>;
  governmentTypes: Record<string, GovernmentType>;
  /** Inputs for `resolveLaunchSchedule`; the page resolves them against its own clock. */
  launch: LaunchScheduleInput;
};

/** 60s is enough to collapse anonymous stampedes; still fresh for repeat visitors. */
const LANDING_DATA_TTL_MS = 60_000;

let cached: { data: LandingDataSnapshot; expiresAt: number } | null = null;
let inflight: Promise<LandingDataSnapshot> | null = null;

/** Test / admin seam: drop the in-process landing snapshot. */
export function invalidateLandingDataCache(): void {
  cached = null;
}

async function loadLandingData(): Promise<LandingDataSnapshot> {
  const db = await getDb();
  const [config, gs, enabledIds, countRows, countryStateDocs] = await Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { seedYear: 1, maintenanceMode: 1, maintenanceExpectedEnd: 1 } }
    ),
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          startingYear: 1,
          currentYear: 1,
          currentTurn: 1,
          isActive: 1,
          nextScheduledTurn: 1,
          regionMode: 1,
        },
      }
    ),
    getEnabledCountryIdsFromDb(db),
    charactersCollection(db)
      .aggregate<{ _id: string | null; count: number }>([
        { $match: { retiredAt: { $exists: false } } },
        { $group: { _id: "$countryId", count: { $sum: 1 } } },
      ])
      .toArray(),
    countryStateCollection(db)
      .find({}, { projection: { _id: 1, governmentType: 1 } })
      .toArray(),
  ]);

  const seedYear = config?.seedYear ?? gs?.startingYear ?? 1979;
  // A world never runs backwards; anything older than its seed is a stale row.
  const currentYear = Math.max(seedYear, gs?.currentYear ?? seedYear);
  const regionMode: RegionMode =
    (gs as { regionMode?: RegionMode } | null)?.regionMode === "rp" ? "rp" : "full";

  // Live player counts per playable country. Default every enabled country to 0
  // so a freshly-reset world still renders a marker that reads "0 playing".
  const playerCounts: Record<string, number> = {};
  for (const id of enabledIds) playerCounts[id] = 0;
  for (const row of countRows) {
    if (row._id && row._id in playerCounts) playerCounts[row._id] = row.count;
  }

  const governmentTypes = buildGovernmentTypeMap(countryStateDocs);
  const nextTurn = gs?.nextScheduledTurn ? new Date(gs.nextScheduledTurn) : null;
  const launch: LaunchScheduleInput = {
    maintenanceMode: normalizeMaintenanceMode(config?.maintenanceMode),
    maintenanceExpectedEnd: config?.maintenanceExpectedEnd || null,
    currentTurn: gs?.currentTurn ?? 1,
    turnsActive: gs?.isActive === true,
    nextScheduledTurn:
      nextTurn && !Number.isNaN(nextTurn.getTime()) ? nextTurn.toISOString() : null,
  };

  return { seedYear, currentYear, regionMode, playerCounts, governmentTypes, launch };
}

/**
 * Process-local, short-TTL cache for anonymous landing Mongo reads.
 *
 * The page stays `force-dynamic` so `getAuthUser()` can still redirect signed-in
 * visitors, but concurrent anonymous hits share one snapshot for ~60s (including
 * the characters `$group` aggregation) instead of each paying a fresh round-trip.
 * In-flight requests coalesce on a single promise to avoid thundering herds at
 * TTL expiry.
 */
export async function getCachedLandingData(): Promise<LandingDataSnapshot> {
  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  if (inflight) return inflight;

  inflight = loadLandingData()
    .then((data) => {
      cached = { data, expiresAt: Date.now() + LANDING_DATA_TTL_MS };
      return data;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}
