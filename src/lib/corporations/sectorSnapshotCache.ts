import { ObjectId, type Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { createDbScopedCache } from "@/lib/db/clientScopedCache";

/** Sector fields the world snapshot carries, so live rows can stand in for cached ones. */
export const WORLD_SECTOR_SNAPSHOT_PROJECTION = {
  corporationId: 1,
  stateId: 1,
  countryId: 1,
  sectorType: 1,
  revenue: 1,
  realizedRevenue: 1,
  strategyId: 1,
  transitionFromStrategyId: 1,
  transitionStartTurn: 1,
  operatingCapacityUnits: 1,
  capitalStock: 1,
  plantCount: 1,
  producedUnits: 1,
  buildQueue: 1,
} as const;

export type WorldSectorSnapshotRow = Pick<
  CorporateSector,
  | "_id"
  | "corporationId"
  | "stateId"
  | "countryId"
  | "sectorType"
  | "revenue"
  | "realizedRevenue"
  | "strategyId"
  | "transitionFromStrategyId"
  | "transitionStartTurn"
  | "operatingCapacityUnits"
  | "capitalStock"
  | "plantCount"
  | "producedUnits"
  | "buildQueue"
>;

export type WorldCorporationSnapshotRow = Pick<
  Corporation,
  | "_id"
  | "name"
  | "sequentialId"
  | "logoUrl"
  | "brandColor"
  | "countryId"
  | "liquidCurrencyCode"
  | "type"
  | "unlockedTechNodeIds"
  | "techDecadeLane"
  | "frontierProgrammes"
  | "frontierMethods"
>;

export interface WorldSectorSnapshot {
  allSectorsRaw: CorporateSector[];
  corpByIdForLookup: Map<string, Corporation>;
}

const SNAPSHOT_TTL_MS = 60_000;

const snapshotCache = createDbScopedCache<{
  turn: number;
  expiresAt: number;
  promise: Promise<WorldSectorSnapshot>;
}>();

const invalidators = new Set<(db: Db) => void>();

/** Register a sibling module cache to clear whenever sector/build state mutates. */
export function registerSectorCacheInvalidator(fn: (db: Db) => void): void {
  invalidators.add(fn);
}

/** Drop cached world sector snapshots for `db` after a sector or build mutation. */
export function invalidateSectorSnapshotCache(db: Db): void {
  snapshotCache.delete(db);
  for (const fn of invalidators) fn(db);
}

async function loadWorldSectorSnapshot(db: Db): Promise<WorldSectorSnapshot> {
  const rows = await corporateSectorsCollection(db)
    .find({}, { projection: WORLD_SECTOR_SNAPSHOT_PROJECTION })
    .toArray();
  const allSectorsRaw = rows as WorldSectorSnapshotRow[] as CorporateSector[];
  const corpIds = [...new Set(allSectorsRaw.map((s) => s.corporationId.toString()))].filter((cid) =>
    ObjectId.isValid(cid)
  );
  const corps =
    corpIds.length > 0
      ? await corporationsCollection(db)
          .find(
            { _id: { $in: corpIds.map((cid) => new ObjectId(cid)) } },
            {
              projection: {
                _id: 1,
                name: 1,
                sequentialId: 1,
                logoUrl: 1,
                brandColor: 1,
                countryId: 1,
                liquidCurrencyCode: 1,
                type: 1,
                unlockedTechNodeIds: 1,
                techDecadeLane: 1,
                frontierProgrammes: 1,
                frontierMethods: 1,
              },
            }
          )
          .toArray()
      : [];
  const corpByIdForLookup = new Map<string, Corporation>(
    corps.map((c) => [c._id.toString(), c as Corporation])
  );
  return { allSectorsRaw, corpByIdForLookup };
}

/**
 * Shared per-turn (60s TTL, write-invalidated) world sector and owner snapshot.
 * Avoids scanning every sector and corporation in the DB on every sector detail page load.
 */
export function getWorldSectorSnapshot(db: Db, currentTurn: number): Promise<WorldSectorSnapshot> {
  const now = Date.now();
  const cached = snapshotCache.peek(db);
  if (cached && cached.turn === currentTurn && cached.expiresAt > now) {
    return cached.promise;
  }
  const promise = loadWorldSectorSnapshot(db).catch((err) => {
    if (snapshotCache.peek(db)?.promise === promise) snapshotCache.delete(db);
    throw err;
  });
  snapshotCache.set(db, { turn: currentTurn, expiresAt: now + SNAPSHOT_TTL_MS, promise });
  return promise;
}

/**
 * The cached world list with one company's rows swapped for ones just read.
 * Another web process may have served that company's last order, so its own
 * page must not wait out the snapshot TTL to see it. Never edits the snapshot.
 */
export function withLiveCompanySectors(
  snapshotSectors: readonly CorporateSector[],
  corporationId: ObjectId,
  liveSectors: readonly CorporateSector[]
): CorporateSector[] {
  return [
    ...snapshotSectors.filter((sector) => !sector.corporationId.equals(corporationId)),
    ...liveSectors,
  ];
}
