import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CountryState } from "@/lib/db/types/countryState";
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";

const MAX_COUNTRY_STATE_ENTRIES = 64;
const cache = createDbScopedCache(
  () => new BoundedLruMap<CountryId, CountryState>(MAX_COUNTRY_STATE_ENTRIES)
);

export function getCachedCountryState(db: Db, countryId: CountryId): CountryState | undefined {
  return cache.peek(db)?.get(countryId);
}

export function setCachedCountryState(db: Db, state: CountryState): void {
  cache.get(db).set(state.countryId, state);
}

export function invalidateCachedCountryState(db: Db, countryId: CountryId): void {
  cache.peek(db)?.delete(countryId);
}

/** Test-only: nuke the cache for a Db instance. */
export function clearCountryStateCacheForDb(db: Db): void {
  cache.delete(db);
}
