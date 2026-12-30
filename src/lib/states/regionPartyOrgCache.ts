import type { Db } from "mongodb";
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
import type { CountryId } from "@/lib/constants/countries";

const REGION_PARTY_ORG_CACHE_TTL_MS = 30_000;
const MAX_REGION_PARTY_ORG_ENTRIES = 256;

interface CacheEntry<T> {
  expiresAt: number;
  promise: Promise<T>;
}

const regionPartyOrgCache = createDbScopedCache(
  () => new BoundedLruMap<string, CacheEntry<unknown>>(MAX_REGION_PARTY_ORG_ENTRIES)
);

function cacheKey(db: Db, countryId: CountryId, stateId: string): string | null {
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  return dbName.length === 0 ? null : `${dbName}:${countryId}:${stateId}`;
}

/** Short-lived per-region cache for the region page's party-Org rows. */
export function withRegionPartyOrgCache<T>(
  db: Db,
  countryId: CountryId,
  stateId: string,
  loader: () => Promise<T>
): Promise<T> {
  const key = cacheKey(db, countryId, stateId);
  if (key === null) return loader();
  const now = Date.now();
  const dbCache = regionPartyOrgCache.get(db) as BoundedLruMap<string, CacheEntry<T>>;
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) return cached.promise;
  dbCache.prune((entry) => entry.expiresAt <= now);
  const promise = loader().catch((err) => {
    const cur = regionPartyOrgCache.peek(db) as BoundedLruMap<string, CacheEntry<T>> | undefined;
    if (cur?.get(key)?.promise === promise) cur.delete(key);
    throw err;
  });
  dbCache.set(key, { expiresAt: now + REGION_PARTY_ORG_CACHE_TTL_MS, promise });
  return promise;
}

/** Drop the cached party-Org rows for one region after a mutation (e.g. Build Organization). */
export function invalidateRegionPartyOrgCache(db: Db, countryId: CountryId, stateId: string): void {
  const key = cacheKey(db, countryId, stateId);
  if (key === null) return;
  (regionPartyOrgCache.peek(db) as BoundedLruMap<string, CacheEntry<unknown>> | undefined)?.delete(
    key
  );
}

export function resetRegionPartyOrgCacheForTests(db?: Db): void {
  if (db) regionPartyOrgCache.delete(db);
  else regionPartyOrgCache.clear();
}
