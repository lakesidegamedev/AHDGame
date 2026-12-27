import type { Db } from "mongodb";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import { seededInWorld } from "@/lib/country/rules/seededRegistration";
import type { CountryGameState } from "@/lib/db/types/gameState";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";

/**
 * The runtime "registered countries" set: the static COUNTRY_ORDER base PLUS any
 * country whose countryGameStates row has been flipped to `status: "active"`
 * (e.g. a seceded SCO/WAL). De-duped; COUNTRY_ORDER first, then activated extras
 * in deterministic order. This is the iteration/processing source — use it instead
 * of raw COUNTRY_ORDER at any server site that must reflect live countries.
 */
/**
 * The dissolved ids out of a batch of `countryGameStates` rows. Shared so the
 * registry and the dissolved-set loader below cannot drift apart on what
 * "dissolved" means.
 */
function dissolvedIdsFrom(docs: CountryGameState[]): Set<string> {
  return new Set(docs.filter((d) => d.dissolvedTurn != null).map((d) => String(d._id)));
}

/**
 * Countries that have been absorbed into another and no longer exist.
 *
 * Distinct from "not registered": most entities the world models — Canada, the
 * Benelux, Albania, the Soviet republics — have no `countryGameStates` row at
 * all and are perfectly alive. Only a row carrying `dissolvedTurn` says a state
 * has ceased to be, so per-turn processing that must not act on behalf of a
 * dead state tests THIS, never registry membership.
 */
export async function getDissolvedCountryIds(db: Db): Promise<Set<string>> {
  const docs = await countryGameStatesCollection(db)
    .find({ dissolvedTurn: { $ne: null } })
    .project<CountryGameState>({ _id: 1, dissolvedTurn: 1 })
    .toArray();
  return dissolvedIdsFrom(docs);
}

const COUNTRY_REGISTRY_CACHE_TTL_MS = 30_000;

interface CountryRegistryCacheEntry {
  docs: CountryGameState[];
  expiresAt: number;
}

const countryRegistryCache = new Map<string, CountryRegistryCacheEntry>();
const countryRegistryInFlight = new Map<string, Promise<CountryGameState[]>>();

function getCacheDbName(db: Db): string | null {
  const name = (db as { databaseName?: unknown }).databaseName;
  return typeof name === "string" && name.length > 0 ? name : null;
}

/** Invalidate cached countryGameStates registry rows for one database or all. */
export function invalidateRegisteredCountriesCache(dbName?: string): void {
  if (dbName) {
    countryRegistryCache.delete(dbName);
    countryRegistryInFlight.delete(dbName);
    return;
  }
  countryRegistryCache.clear();
  countryRegistryInFlight.clear();
}

/**
 * Shared projected read of `countryGameStates` cached for 30s per database name.
 * Lets RootLayout derive both registered and enabled lists from a single scan.
 * Un-named mock Db instances skip the process cache so tests never collide.
 */
export async function getCountryRegistryDocs(db: Db): Promise<CountryGameState[]> {
  const dbName = getCacheDbName(db);
  const now = Date.now();
  if (dbName) {
    const cached = countryRegistryCache.get(dbName);
    if (cached && cached.expiresAt > now) {
      return cached.docs;
    }
    const inflight = countryRegistryInFlight.get(dbName);
    if (inflight) {
      return inflight;
    }
  }

  const loadPromise = countryGameStatesCollection(db)
    .find(
      {},
      { projection: { _id: 1, status: 1, enabledForPlayers: 1, dissolvedTurn: 1, absentInEra: 1 } }
    )
    .toArray()
    .then((docs) => {
      if (dbName) {
        countryRegistryCache.set(dbName, {
          docs,
          expiresAt: Date.now() + COUNTRY_REGISTRY_CACHE_TTL_MS,
        });
      }
      return docs;
    })
    .finally(() => {
      if (dbName) {
        countryRegistryInFlight.delete(dbName);
      }
    });

  if (dbName) {
    countryRegistryInFlight.set(dbName, loadPromise);
  }
  return loadPromise;
}

export async function getRegisteredCountryIds(db: Db): Promise<CountryId[]> {
  // Every row, projected: actives widen the base, dissolved and era-absent rows
  // narrow it, and a missing row keeps a late-joining country out.
  const docs = await getCountryRegistryDocs(db);
  return registeredIdsFrom(docs);
}

/**
 * The registry answer for a world's `countryGameStates` rows. Pass every row:
 * a row-gated country is registered only when the world holds its row.
 */
export function registeredIdsFrom(docs: CountryGameState[]): CountryId[] {
  const activeExtra = docs
    .filter((d) => d.status === "active" && d.dissolvedTurn == null && d.absentInEra !== true)
    .map((d) => d._id as CountryId)
    .filter((id) => !COUNTRY_ORDER.includes(id));
  // A country absorbed into another leaves the registry. Without this the base
  // list is add-only and a merged country stays enumerated forever.
  const dissolved = dissolvedIdsFrom(docs);
  /*
   * A country that does not exist in this era leaves the registry too.
   *
   * ⚠️ IT MUST NARROW THE SAME LIST DISSOLUTION DOES, or the two readers of this
   * concept contradict each other. `countryAccess` already answers
   * `registered: false` for an `absentInEra` row -- deliberately the identical
   * answer it gives a dissolved one -- while this function, which its own doc
   * calls "the iteration/processing source", still returned East Germany in a
   * 2019 world. The page said the country did not exist and every per-turn phase
   * went on simulating it: exactly the failure the dissolved filter above was
   * added to stop.
   *
   * The two causes stay distinct in the DATA -- `getDissolvedCountryIds` reads
   * `dissolvedTurn` alone, because merge idempotency depends on "absorbed" not
   * meaning "absent" -- but they produce the same registry answer.
   */
  const absent = new Set(docs.filter((d) => d.absentInEra === true).map((d) => String(d._id)));
  // Stable order: COUNTRY_ORDER base, then activated extras (sorted for determinism).
  const rowIds = new Set(docs.map((d) => String(d._id)));
  return seededInWorld(
    [...COUNTRY_ORDER, ...activeExtra.sort()].filter((id) => !dissolved.has(id) && !absent.has(id)),
    rowIds
  );
}

/**
 * The live countries, as a set, for filtering a collection scan.
 *
 * A DISSOLVED COUNTRY KEEPS ITS BUDGET DOC — for history, for the wiki, and so a
 * merge has somewhere to stamp `mergedInto`. Every fiscal phase that scans
 * `federalBudget.find({})` therefore has to exclude it explicitly, or an absorbed
 * country goes on running a full simulation for ever: tax bases growing, treasury
 * accruing, reporting a national economy it has neither the regions nor the
 * population to earn. A reunified Germany left its predecessor shell computing
 * the same GDP and tax bases as the live unified state, and a treasury the merge
 * had zeroed climbed back into the billions.
 */
export async function getRegisteredCountryIdSet(db: Db): Promise<Set<string>> {
  return new Set<string>(await getRegisteredCountryIds(db));
}

/**
 * Mark a latent country live: idempotent upsert of an active+enabled row. Called
 * by the SP2d secession actuation (and admin tools). Surfacing is immediate —
 * getRegisteredCountryIds + the access layer both read this row at runtime.
 */
export async function activateCountry(db: Db, countryId: CountryId): Promise<void> {
  await countryGameStatesCollection(db).updateOne(
    { _id: countryId },
    { $set: { status: "active", enabledForPlayers: true, updatedAt: new Date() } },
    { upsert: true }
  );
  invalidateRegisteredCountriesCache(getCacheDbName(db) ?? undefined);
}
