import type { Db } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { State } from "@/lib/db/types/state";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
import { registerSectorCacheInvalidator } from "@/lib/corporations/sectorSnapshotCache";
import {
  loadWorldBookTotals,
  type WorldBookTotals,
} from "@/lib/market/producerMarket/loadFundedCountryBooks";

export const COMMODITY_DETAIL_CACHE_TTL_MS = 60_000;
const WORLD_BOOK_TOTALS_MAX_ENTRIES = 96;

export type CommodityDetailCachedCorp = Pick<
  Corporation,
  | "_id"
  | "name"
  | "type"
  | "sequentialId"
  | "logoUrl"
  | "countryId"
  | "countryOwnerId"
  | "liquidCurrencyCode"
  | "marketingBudget"
  | "headquartersState"
>;

export interface CommodityDetailWorldSnapshot {
  allSectors: CorporateSector[];
  allCorps: CommodityDetailCachedCorp[];
  allStates: State[];
}

interface SnapshotEntry {
  turn: number;
  expiresAt: number;
  basePromise: Promise<{ allSectors: CorporateSector[]; allStates: State[] }>;
  corpsPromise?: Promise<CommodityDetailCachedCorp[]>;
  corpsWithBudgetsPromise?: Promise<CommodityDetailCachedCorp[]>;
}

const snapshotCache = createDbScopedCache<SnapshotEntry>();

const worldBookTotalsCache = createDbScopedCache<
  BoundedLruMap<string, { expiresAt: number; promise: Promise<Map<string, WorldBookTotals>> }>
>(() => new BoundedLruMap(WORLD_BOOK_TOTALS_MAX_ENTRIES));

registerSectorCacheInvalidator((db) => {
  snapshotCache.delete(db);
});

/** Drop cached commodity detail world snapshots and book totals for `db` (for tests). */
export function clearCommodityDetailCache(db?: Db): void {
  if (db) {
    snapshotCache.delete(db);
    worldBookTotalsCache.delete(db);
  } else {
    snapshotCache.clear();
    worldBookTotalsCache.clear();
  }
}

function getOrCreateSnapshotEntry(
  db: Db,
  currentTurn: number,
  sectorProjection: Record<string, 0 | 1>
): SnapshotEntry {
  const now = Date.now();
  const existing = snapshotCache.peek(db);
  if (existing && existing.turn === currentTurn && existing.expiresAt > now) {
    return existing;
  }

  const basePromise = Promise.all([
    corporateSectorsCollection(db).find({}, { projection: sectorProjection }).toArray(),
    statesCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray(),
  ])
    .then(([allSectors, allStates]) => ({ allSectors, allStates }))
    .catch((err) => {
      if (snapshotCache.peek(db)?.basePromise === basePromise) snapshotCache.delete(db);
      throw err;
    });

  const entry: SnapshotEntry = {
    turn: currentTurn,
    expiresAt: now + COMMODITY_DETAIL_CACHE_TTL_MS,
    basePromise,
  };
  snapshotCache.set(db, entry);
  return entry;
}

/**
 * Shared per-turn (60s TTL, write-invalidated, in-flight deduped) snapshot of all
 * sectors, corporations, and states needed to build commodity detail pages.
 * Non-advertising calls omit marketing budget fields from the corporation projection.
 */
export async function getCachedCommodityWorldSnapshot(
  db: Db,
  currentTurn: number,
  sectorProjection: Record<string, 0 | 1>,
  options: { includeMarketingBudgets?: boolean } = {}
): Promise<CommodityDetailWorldSnapshot> {
  const includeMarketingBudgets = options.includeMarketingBudgets ?? false;
  const entry = getOrCreateSnapshotEntry(db, currentTurn, sectorProjection);

  let corpsPromise: Promise<CommodityDetailCachedCorp[]>;
  if (includeMarketingBudgets) {
    if (!entry.corpsWithBudgetsPromise) {
      const p = corporationsCollection(db)
        .find({})
        .project<CommodityDetailCachedCorp>({
          _id: 1,
          name: 1,
          type: 1,
          sequentialId: 1,
          logoUrl: 1,
          countryId: 1,
          countryOwnerId: 1,
          liquidCurrencyCode: 1,
          marketingBudget: 1,
          headquartersState: 1,
        })
        .toArray()
        .catch((err) => {
          if (entry.corpsWithBudgetsPromise === p) entry.corpsWithBudgetsPromise = undefined;
          throw err;
        });
      entry.corpsWithBudgetsPromise = p;
    }
    corpsPromise = entry.corpsWithBudgetsPromise;
  } else {
    if (!entry.corpsPromise) {
      const p = corporationsCollection(db)
        .find({})
        .project<CommodityDetailCachedCorp>({
          _id: 1,
          name: 1,
          type: 1,
          sequentialId: 1,
          logoUrl: 1,
          countryId: 1,
          countryOwnerId: 1,
          liquidCurrencyCode: 1,
        })
        .toArray()
        .catch((err) => {
          if (entry.corpsPromise === p) entry.corpsPromise = undefined;
          throw err;
        });
      entry.corpsPromise = p;
    }
    corpsPromise = entry.corpsPromise;
  }

  const [{ allSectors, allStates }, allCorps] = await Promise.all([
    entry.basePromise,
    corpsPromise,
  ]);
  return { allSectors, allCorps, allStates };
}

/**
 * Shared (60s TTL, LRU-bounded, in-flight deduped) loader for a commodity's
 * multi-turn world supply/demand history totals from `producerMarketOutcomes`.
 * Empty results are evicted immediately so a turn mid-settlement is not pinned.
 */
export function getCachedWorldBookTotals(
  db: Db,
  input: {
    commodity: CommodityType;
    fromTurn: number;
    toTurn: number;
    worldEpochId?: string | null;
  }
): Promise<Map<string, WorldBookTotals>> {
  if (
    !Number.isFinite(input.fromTurn) ||
    !Number.isFinite(input.toTurn) ||
    input.toTurn < input.fromTurn
  ) {
    return Promise.resolve(new Map());
  }
  const epoch = input.worldEpochId;
  if (!epoch) {
    return loadWorldBookTotals(db, {
      commodities: [input.commodity],
      fromTurn: input.fromTurn,
      toTurn: input.toTurn,
      worldEpochId: epoch,
    });
  }

  const key = `${epoch}:${input.commodity}:${input.fromTurn}:${input.toTurn}`;
  const bucket = worldBookTotalsCache.get(db);
  const now = Date.now();
  const cached = bucket.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }

  const forget = () => {
    if (bucket.get(key)?.promise === promise) bucket.delete(key);
  };
  const promise = loadWorldBookTotals(db, {
    commodities: [input.commodity],
    fromTurn: input.fromTurn,
    toTurn: input.toTurn,
    worldEpochId: epoch,
  })
    .then((totals) => {
      if (totals.size === 0) forget();
      return totals;
    })
    .catch((err) => {
      forget();
      throw err;
    });

  bucket.set(key, { expiresAt: now + COMMODITY_DETAIL_CACHE_TTL_MS, promise });
  return promise;
}
