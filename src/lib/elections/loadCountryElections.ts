import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { ElectionDisplay } from "@/lib/db/types/display";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { resolveElections } from "@/lib/elections/resolveElection";
import { findVoluntaryWithdrawals } from "@/lib/elections/voluntaryWithdrawal";
import { toElectionListDisplay } from "./electionDisplay";
import { electionsCollection } from "@/lib/db/repositories/elections";

export interface ElectionsViewerContext {
  userId: string | null;
  isAdmin: boolean;
  activeCharacterId: string | null;
}

const COUNTRY_ELECTIONS_CACHE_TTL_MS = 30_000;
const countryElectionsCache = new Map<string, { expiresAt: number; data: ElectionDisplay[] }>();
const countryElectionsInflight = new Map<string, Promise<ElectionDisplay[]>>();

export function resetCountryElectionsCacheForTests(): void {
  countryElectionsCache.clear();
  countryElectionsInflight.clear();
}

const ELECTION_SUMMARY_PROJECTION = {
  _id: 1,
  seatId: 1,
  countryId: 1,
  state: 1,
  electionType: 1,
  senateClass: 1,
  chamberClass: 1,
  cycle: 1,
  status: 1,
  totalSeats: 1,
  allocationMethod: 1,
  startTime: 1,
  primaryEndTime: 1,
  endTime: 1,
  startTurn: 1,
  primaryEndTurn: 1,
  endTurn: 1,
  primaryWinners: 1,
  specialElection: 1,
  specialPresidentRound: 1,
  snapElection: 1,
  snapReason: 1,
  snapTriggerBillId: 1,
  campaignRulesVersion: 1,
  bulgarianFoundingRound: 1,
  hungarianAssemblyRound: 1,
  hungarianModernByElection: 1,
  hungarianModernAssembly: 1,
  russianAssembly: 1,
  russianPresident: 1,
  runoff: 1,
} as const;

async function fetchPublicCountryElections(
  db: Awaited<ReturnType<typeof getDb>>,
  countryId: CountryId
): Promise<ElectionDisplay[]> {
  const query: Record<string, unknown> = { status: { $in: ["upcoming", "active"] } };
  // Match explicit countryId, or legacy US docs that predate the field.
  if (countryId === COUNTRY_CONFIGS.US.id) {
    query.$or = [{ countryId: COUNTRY_CONFIGS.US.id }, { countryId: { $exists: false } }];
  } else {
    query.countryId = countryId;
  }
  const elections = await electionsCollection(db)
    .find(query, { projection: ELECTION_SUMMARY_PROJECTION })
    .sort({ state: 1, electionType: 1, senateClass: 1 })
    .toArray();
  const resolved = await resolveElections(db, elections, {
    view: "summary",
    userId: null,
    isAdmin: false,
    activeCharacterId: null,
  });
  return resolved.map(toElectionListDisplay);
}

/**
 * Load all upcoming/active summary elections for a country, resolved for the
 * given viewer. Mirrors GET /api/elections (country + view=summary) but without
 * pagination. Shared by the route and the server component that seeds the page.
 *
 * Summary mode is viewer-independent except for `viewerWithdrew`, so we cache
 * the public summary per database+country and overlay withdrawals per viewer.
 */
export async function loadCountryElections(
  countryId: CountryId,
  viewer: ElectionsViewerContext
): Promise<ElectionDisplay[]> {
  const db = await getDb();
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  const canCache = dbName.length > 0;
  let base: ElectionDisplay[];

  if (canCache) {
    const cacheKey = `${dbName}:${countryId}`;
    const now = Date.now();
    const cached = countryElectionsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      base = cached.data;
    } else {
      let inflight = countryElectionsInflight.get(cacheKey);
      if (!inflight) {
        inflight = fetchPublicCountryElections(db, countryId)
          .then((data) => {
            countryElectionsCache.set(cacheKey, {
              expiresAt: Date.now() + COUNTRY_ELECTIONS_CACHE_TTL_MS,
              data,
            });
            return data;
          })
          .finally(() => {
            countryElectionsInflight.delete(cacheKey);
          });
        countryElectionsInflight.set(cacheKey, inflight);
      }
      base = await inflight;
    }
  } else {
    base = await fetchPublicCountryElections(db, countryId);
  }

  const { activeCharacterId } = viewer;
  if (!activeCharacterId || !ObjectId.isValid(activeCharacterId) || base.length === 0) {
    return base;
  }
  const electionIds = base.filter((e) => ObjectId.isValid(e.id)).map((e) => new ObjectId(e.id));
  const withdrewFrom = await findVoluntaryWithdrawals(
    db,
    new ObjectId(activeCharacterId),
    electionIds
  );
  if (withdrewFrom.size === 0) return base;
  return base.map((e) => (withdrewFrom.has(e.id) ? { ...e, viewerWithdrew: true } : e));
}
