import { cache } from "react";
import { logger } from "@/lib/observability/logger";
import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { BoundedLruMap, createDbScopedCache, type DbScopedCache } from "@/lib/db/clientScopedCache";
import type { Character } from "@/lib/db/types/character";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PartyBudget } from "@/lib/db/types/partyBudget";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { User } from "@/lib/db/types/user";
import { type CountryId } from "@/lib/constants/countries";
import { getAuthUserWithCharacter } from "@/lib/auth";
import type { RegionPartyPosition } from "@/lib/demographics/preferredParty";
import { buildRegionTurnoutResponse } from "@/lib/demographics/regionTurnout";
import type { ActiveModifier } from "@/lib/utils/approvalModifiers";
import { getRegionalApprovalData } from "@/lib/states/approval/getRegionalApprovalData";
import { JP_GEOGRAPHY } from "@/lib/countries/jp/geography";
import { UK_GEOGRAPHY } from "@/lib/countries/uk/geography";
import { DE_GEOGRAPHY } from "@/lib/countries/de/geography";
import { CN_GEOGRAPHY } from "@/lib/countries/cn/geography";
import { IE_GEOGRAPHY } from "@/lib/countries/ie/geography";
import { DD_GEOGRAPHY } from "@/lib/countries/dd/geography";
import { BR_GEOGRAPHY } from "@/lib/countries/br/geography";
import { SCO_GEOGRAPHY } from "@/lib/countries/sco/geography";
import { WAL_GEOGRAPHY } from "@/lib/countries/wal/geography";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { usersCollection } from "@/lib/db/repositories/users";
import { resolveCharacterAvatarUrl } from "@/lib/character/avatarUrl";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { hydrateCharacterAvatars } from "@/lib/character/avatarHydration";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { partyBudgetCollection } from "@/lib/db/repositories/partyBudget";

/**
 * Coerce a Mongo timestamp field to an ISO string for client serialization.
 *
 * Documents seeded under the 1991 preset pass through a
 * `JSON.parse(JSON.stringify())` deep-clone (see `applyEra1991DemographicAdjustments`)
 * which turns `Date` fields into ISO strings before they're persisted. Calling
 * `.toISOString()` on those values throws ("not a function") and crashes the
 * region page. Handle both real `Date`s and already-stringified values so the
 * page renders regardless of which preset seeded the world.
 */
export function toIsoStringOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : null;
}

/** Per-country geography registry ids kept for the country snapshot harness. */
export const REGION_DEMOGRAPHIC_CATEGORY_IDS: Partial<Record<CountryId, string[]>> = {
  UK: UK_GEOGRAPHY.demographicCategoryIds,
  JP: JP_GEOGRAPHY.demographicCategoryIds,
  DE: DE_GEOGRAPHY.demographicCategoryIds,
  IE: IE_GEOGRAPHY.demographicCategoryIds,
  CN: CN_GEOGRAPHY.demographicCategoryIds,
  BR: BR_GEOGRAPHY.demographicCategoryIds,
  DD: DD_GEOGRAPHY.demographicCategoryIds,
  // Seceded nations share the UK archetype profile (uk_archetypes).
  SCO: SCO_GEOGRAPHY.demographicCategoryIds,
  WAL: WAL_GEOGRAPHY.demographicCategoryIds,
};

// ── Shared data-fetching helpers ──

export const REGION_STATE_PROJECTION = {
  sectorOutputSnapshots: 0,
  sectorRevenueSnapshots: 0,
  conflictCapacityApplied: 0,
  subhourBase: 0,
} as const;

export const getRegionState = cache(
  async (stateId: string, countryId: CountryId): Promise<State | null> => {
    try {
      const db = await getDb();
      return statesCollection(db).findOne(
        { _id: stateId, countryId },
        { projection: REGION_STATE_PROJECTION }
      );
    } catch (error) {
      logger.error("regionData", "Error fetching region state:", error);
      return null;
    }
  }
);

export const getCountryParties = cache(async (countryId: CountryId): Promise<PoliticalParty[]> => {
  try {
    const db = await getDb();
    return politicalPartiesCollection(db)
      .find(
        { countryId },
        {
          projection: {
            sequentialId: 1,
            name: 1,
            abbreviation: 1,
            color: 1,
            economicPosition: 1,
            socialPosition: 1,
            isDefault: 1,
            isDefunct: 1,
          },
        }
      )
      .sort({ sequentialId: 1 })
      .toArray();
  } catch (error) {
    logger.error("regionData", "Error fetching country parties:", error);
    return [];
  }
});

export const getRegionStatePartyOrgRows = cache(
  async (stateId: string, countryId: CountryId): Promise<StatePartyOrg[]> => {
    try {
      const db = await getDb();
      return statePartyOrgCollection(db)
        .find(
          { countryId, stateId },
          {
            projection: {
              _id: 1,
              stateId: 1,
              partyId: 1,
              countryId: 1,
              organization: 1,
              registration: 1,
              politicalStrength: 1,
              chairId: 1,
              viceChairId: 1,
              treasurerId: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          }
        )
        .toArray();
    } catch (error) {
      logger.error("regionData", "Error fetching statePartyOrg rows:", error);
      return [];
    }
  }
);

export async function getUserData() {
  const authData = await getAuthUserWithCharacter();
  if (!authData) return null;

  return {
    ...authData,
    isAdmin: authData.isAdmin ?? false,
  };
}

export async function getCurrentPartyNav(
  character:
    | {
        party?: string | null;
        countryId?: CountryId | null;
      }
    | null
    | undefined,
  preloadedParties?: readonly Pick<PoliticalParty, "sequentialId" | "name" | "countryId">[]
) {
  if (!character?.party || !character.countryId || !Number.isFinite(Number(character.party))) {
    return null;
  }

  if (preloadedParties && character.countryId) {
    const seqId = Number(character.party);
    const match = preloadedParties.find((p) => p.sequentialId === seqId);
    if (match) {
      return {
        id: character.party,
        name: match.name,
        countryId: match.countryId ?? character.countryId,
      };
    }
    return null;
  }

  const db = await getDb();
  const party = await politicalPartiesCollection(db).findOne(
    { sequentialId: Number(character.party), countryId: character.countryId },
    { projection: { name: 1, countryId: 1 } }
  );
  if (!party) return null;

  return {
    id: character.party,
    name: party.name,
    countryId: party.countryId,
  };
}

export async function getRegionDemographics(stateId: string, countryId: CountryId) {
  try {
    const db = await getDb();
    const demographics = await stateDemographicsCollection(db).findOne({
      _id: stateId,
      countryId: countryId,
    });
    return { demographics };
  } catch (error) {
    logger.error("regionData", "Error fetching demographics:", error);
    return { demographics: null };
  }
}

export async function getRegionTurnout(stateId: string, countryId: CountryId) {
  try {
    // SSOT shared with GET /api/country/[code]/region/[id]/turnout. Queries by
    // `_id` only (legacy US docs predate the countryId field) and falls back to
    // baselines when a region has no document, so the turnout tab always fills.
    return await buildRegionTurnoutResponse(stateId, countryId);
  } catch (error) {
    logger.error("regionData", "Error fetching turnout:", error);
    return null;
  }
}

export async function getStatePartyBudgets(
  db: Awaited<ReturnType<typeof getDb>>,
  countryId: CountryId,
  stateId: string
) {
  // Phase 2: surface the state-scope GOTV / Suppression / OrgBuilding
  // percentages each party has set in this state, indexed by partyId.
  // Mutation lives canonically on the State Party page; the Politics
  // tab only displays + deep-links.
  try {
    const rows = await partyBudgetCollection(db)
      .find({ countryId, scope: "state", stateId })
      .toArray();
    const out: Record<
      string,
      {
        gotvBudgetPercent: number;
        gotvTargetCategory?: string;
        gotvTargetGroup?: string;
        suppressionBudgetPercent: number;
        suppressionTargetCategory?: string;
        suppressionTargetGroup?: string;
        orgBuildingPercent: number;
      }
    > = {};
    for (const r of rows) {
      const partyId = String(r.partyId ?? "");
      if (!partyId) continue;
      out[partyId] = {
        gotvBudgetPercent: Number(r.gotvBudgetPercent ?? 0),
        gotvTargetCategory: r.gotvTargetCategory,
        gotvTargetGroup: r.gotvTargetGroup,
        suppressionBudgetPercent: Number(r.suppressionBudgetPercent ?? 0),
        suppressionTargetCategory: r.suppressionTargetCategory,
        suppressionTargetGroup: r.suppressionTargetGroup,
        orgBuildingPercent: Number(r.orgBuildingPercent ?? 0),
      };
    }
    return out;
  } catch (error) {
    logger.error("regionData", "Error fetching state party budgets:", error);
    return {};
  }
}

export function electorateProjectionPartiesFromDocs(
  parties: readonly Pick<
    PoliticalParty,
    | "sequentialId"
    | "name"
    | "abbreviation"
    | "color"
    | "economicPosition"
    | "socialPosition"
    | "isDefunct"
  >[]
): RegionPartyPosition[] {
  return [...parties]
    .filter((party) => party.isDefunct !== true)
    .sort((a, b) => a.sequentialId - b.sequentialId)
    .map((party) => ({
      partyId: String(party.sequentialId),
      name: party.name,
      abbreviation: party.abbreviation ?? String(party.sequentialId),
      color: party.color ?? "#888888",
      economicPosition: party.economicPosition ?? 0,
      socialPosition: party.socialPosition ?? 0,
    }));
}

export async function getElectorateProjectionParties(
  db: Db,
  countryId: CountryId
): Promise<RegionPartyPosition[]> {
  const parties = await politicalPartiesCollection(db)
    .find({ countryId, isDefunct: { $ne: true } })
    .project<
      Pick<
        PoliticalParty,
        "sequentialId" | "name" | "abbreviation" | "color" | "economicPosition" | "socialPosition"
      >
    >({
      sequentialId: 1,
      name: 1,
      abbreviation: 1,
      color: 1,
      economicPosition: 1,
      socialPosition: 1,
    })
    .sort({ sequentialId: 1 })
    .toArray();

  return electorateProjectionPartiesFromDocs(parties);
}

const REGION_CACHE_TTL_MS = 30_000;
const REGION_PLAYERS_SSR_LIMIT = 100;

type RegionPartyOrgEntry = Awaited<ReturnType<typeof loadRegionPartyOrg>>;
type RegionPlayerEntry = Awaited<ReturnType<typeof loadRegionPlayers>>;
type RegionNppEntry = Awaited<ReturnType<typeof loadRegionNPPs>>;
type RegionOfficialsEntry = Awaited<ReturnType<typeof loadRegionOfficials>>;

const MAX_REGION_CACHE_ENTRIES = 256;
const regionPartyOrgCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<RegionPartyOrgEntry> }>(
      MAX_REGION_CACHE_ENTRIES
    )
);
const regionPlayersCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<RegionPlayerEntry> }>(
      MAX_REGION_CACHE_ENTRIES
    )
);
const regionPlayerCountCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<number> }>(
      MAX_REGION_CACHE_ENTRIES
    )
);
const regionNppsCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<RegionNppEntry> }>(
      MAX_REGION_CACHE_ENTRIES
    )
);
const regionOfficialsCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<RegionOfficialsEntry> }>(
      MAX_REGION_CACHE_ENTRIES
    )
);

function withRegionTtlCache<T>(
  cacheMap: DbScopedCache<BoundedLruMap<string, { expiresAt: number; promise: Promise<T> }>>,
  db: Db,
  key: string,
  loader: () => Promise<T>
): Promise<T> {
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  if (dbName.length === 0) {
    // Skip caching unnamed mock DB instances used by tests.
    return loader();
  }
  const fullKey = `${dbName}:${key}`;
  const now = Date.now();
  const dbCache = cacheMap.get(db);
  const cached = dbCache.get(fullKey);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  dbCache.prune((entry) => entry.expiresAt <= now);
  const promise = loader().catch((err) => {
    const cur = cacheMap.peek(db);
    if (cur?.get(fullKey)?.promise === promise) cur.delete(fullKey);
    throw err;
  });
  dbCache.set(fullKey, { expiresAt: now + REGION_CACHE_TTL_MS, promise });
  return promise;
}

export function resetRegionPartyOrgCacheForTests(db?: Db): void {
  if (db) regionPartyOrgCache.delete(db);
  else regionPartyOrgCache.clear();
}

export function resetRegionPlayersCacheForTests(db?: Db): void {
  if (db) regionPlayersCache.delete(db);
  else regionPlayersCache.clear();
}

export function resetRegionPlayerCountCacheForTests(db?: Db): void {
  if (db) regionPlayerCountCache.delete(db);
  else regionPlayerCountCache.clear();
}

export function resetRegionNPPsCacheForTests(db?: Db): void {
  if (db) regionNppsCache.delete(db);
  else regionNppsCache.clear();
}

export function resetRegionOfficialsCacheForTests(db?: Db): void {
  if (db) regionOfficialsCache.delete(db);
  else regionOfficialsCache.clear();
}

async function loadRegionPartyOrg(
  db: Db,
  stateId: string,
  countryId: CountryId,
  preloaded?: { rows?: StatePartyOrg[]; parties?: PoliticalParty[] }
) {
  const partyOrg =
    preloaded?.rows ?? (await statePartyOrgCollection(db).find({ countryId, stateId }).toArray());

  const partyIds = [...new Set(partyOrg.map((po) => po.partyId))];
  const partySeqIds = partyIds.map(Number).filter(Boolean);
  const partySeqSet = new Set(partySeqIds);
  const parties = preloaded?.parties
    ? preloaded.parties.filter((p) => partySeqSet.has(p.sequentialId) && p.isDefunct !== true)
    : partySeqIds.length
      ? await politicalPartiesCollection(db)
          .find({
            sequentialId: { $in: partySeqIds },
            countryId,
            // A merge keeps the absorbed party as a tombstone for history.
            // Legacy worlds can still carry its pre-cleanup state rows, but
            // those rows are not an active regional party organization.
            isDefunct: { $ne: true },
          })
          .toArray()
      : [];
  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));

  // Batch-fetch chair characters so each state-party card can surface its
  // chair's name without an N+1 query per party.
  const chairIds = partyOrg
    .map((po) => po.chairId)
    .filter((id): id is NonNullable<typeof id> => id != null);
  const chairs = chairIds.length
    ? await charactersCollection(db)
        .find({ _id: { $in: chairIds } })
        .project<{ _id: (typeof chairIds)[number]; name: string; sequentialId?: number }>({
          _id: 1,
          name: 1,
          sequentialId: 1,
        })
        .toArray()
    : [];
  const chairById = new Map(
    chairs.map((c) => [c._id.toString(), { name: c.name, seqId: c.sequentialId }] as const)
  );

  return partyOrg
    .filter((po) => partyMap.has(po.partyId))
    .map((po) => {
      const party = partyMap.get(po.partyId);
      const chairIdStr = po.chairId?.toString();
      const chair = chairIdStr ? chairById.get(chairIdStr) : undefined;
      return {
        ...po,
        countryId,
        partyName: party?.name || po.partyId,
        partyAbbreviation: party?.abbreviation || "???",
        partyColor: party?.color || "#888888",
        isDefault: party?.isDefault ?? false,
        chairName: chair?.name,
        chairCharacterId: chair?.seqId ? String(chair.seqId) : chairIdStr,
      };
    });
}

export async function getRegionPartyOrg(
  stateId: string,
  countryId: CountryId,
  preloaded?: { rows?: StatePartyOrg[]; parties?: PoliticalParty[] }
) {
  try {
    const db = await getDb();
    return await withRegionTtlCache(regionPartyOrgCache, db, `${countryId}:${stateId}`, () =>
      loadRegionPartyOrg(db, stateId, countryId, preloaded)
    );
  } catch (error) {
    logger.error("regionData", "Error fetching region party org:", error);
    return [];
  }
}

export interface RegionApprovalData {
  approval: number;
  baseApproval: number;
  modifiers: ActiveModifier[];
}

export async function getRegionGovernmentApproval(
  stateId: string,
  countryId: CountryId
): Promise<RegionApprovalData | null> {
  try {
    const db = await getDb();
    return await getRegionalApprovalData(db, countryId, stateId);
  } catch {
    return null;
  }
}

const REGION_PLAYER_PROJECTION = {
  _id: 1,
  userId: 1,
  sequentialId: 1,
  name: 1,
  avatarUrl: 1,
  countryId: 1,
  homeState: 1,
  currentOffice: 1,
  party: 1,
  politicalInfluence: 1,
} as const;

type RegionPlayerRow = Pick<
  Character,
  | "_id"
  | "userId"
  | "sequentialId"
  | "name"
  | "avatarUrl"
  | "countryId"
  | "homeState"
  | "currentOffice"
  | "party"
  | "politicalInfluence"
>;

/** Only the fields the region players list and admin picker render. */
export function serializeRegionPlayers(players: Awaited<ReturnType<typeof getRegionPlayers>>) {
  return [...players]
    .sort((a, b) => (b.politicalInfluence || 0) - (a.politicalInfluence || 0))
    .map((p) => ({
      _id: p._id.toString(),
      sequentialId: p.sequentialId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      countryId: p.countryId,
      homeState: p.homeState,
      currentOffice: p.currentOffice,
      party: p.party,
      politicalInfluence: p.politicalInfluence || 0,
      borderKey: p.borderKey,
      tintColor: p.tintColor,
      isAdmin: p.isAdmin,
      isModerator: p.isModerator,
    }));
}

async function loadRegionPlayers(db: Db, stateId: string, countryId?: CountryId) {
  const filter = countryId ? { countryId, homeState: stateId } : { homeState: stateId };
  const players = await charactersCollection(db)
    .find(filter)
    .project<RegionPlayerRow>(REGION_PLAYER_PROJECTION)
    .sort({ politicalInfluence: -1, name: 1 })
    .limit(REGION_PLAYERS_SSR_LIMIT)
    .toArray();

  const userIds = players.map((p) => p.userId);
  if (userIds.length === 0) return [];

  const [users, borderMap] = await Promise.all([
    usersCollection(db)
      .find({ _id: { $in: userIds } })
      .project<
        Pick<
          User,
          | "_id"
          | "isBanned"
          | "patreonProfileBorder"
          | "patreonHighlightColor"
          | "role"
          | "isAdmin"
          | "discordId"
          | "discordAvatar"
        >
      >({
        _id: 1,
        isBanned: 1,
        patreonProfileBorder: 1,
        patreonHighlightColor: 1,
        role: 1,
        isAdmin: 1,
        discordId: 1,
        discordAvatar: 1,
      })
      .toArray(),
    fetchBordersByUserIds(db, userIds),
  ]);
  const bannedUserIds = new Set(users.filter((u) => u.isBanned).map((u) => u._id.toString()));
  const userDataMap = new Map(
    users.map((u) => {
      const border = borderMap.get(u._id.toString());
      return [
        u._id.toString(),
        {
          borderKey: border?.borderKey ?? null,
          tintColor: border?.tintColor ?? null,
          discordId: u.discordId ?? null,
          discordAvatar: u.discordAvatar ?? null,
          isAdmin: u.isAdmin === true || u.role === "admin",
          isModerator: u.role === "moderator" || u.role === "admin" || u.isAdmin === true,
        },
      ];
    })
  );

  return players
    .filter((p) => !bannedUserIds.has(p.userId.toString()))
    .map((p) => {
      const userData = userDataMap.get(p.userId.toString());
      return Object.assign(p, {
        avatarUrl: resolveCharacterAvatarUrl(p, userData) ?? p.avatarUrl,
        borderKey: userData?.borderKey ?? null,
        tintColor: userData?.tintColor ?? null,
        isAdmin: userData?.isAdmin ?? false,
        isModerator: userData?.isModerator ?? false,
      });
    });
}

export async function getRegionPlayers(stateId: string, countryId?: CountryId) {
  try {
    const db = await getDb();
    return await withRegionTtlCache(regionPlayersCache, db, `${countryId ?? "*"}:${stateId}`, () =>
      loadRegionPlayers(db, stateId, countryId)
    );
  } catch (error) {
    logger.error("regionData", "Error fetching region players:", error);
    return [];
  }
}

export async function getRegionPlayerCount(
  stateId: string,
  countryId?: CountryId
): Promise<number> {
  try {
    const db = await getDb();
    const filter = countryId ? { countryId, homeState: stateId } : { homeState: stateId };
    return await withRegionTtlCache(
      regionPlayerCountCache,
      db,
      `${countryId ?? "*"}:${stateId}`,
      () => charactersCollection(db).countDocuments(filter)
    );
  } catch (error) {
    logger.error("regionData", "Error counting region players:", error);
    return 0;
  }
}

async function loadRegionNPPs(
  db: Db,
  stateId: string,
  countryId: CountryId,
  preloadedParties?: readonly PoliticalParty[]
) {
  const npps = await nppsCollection(db)
    .find({ homeState: stateId, retiredAt: null })
    .project<
      Pick<
        NPP,
        | "_id"
        | "name"
        | "party"
        | "homeState"
        | "politicalInfluence"
        | "currentOffice"
        | "avatarUrl"
        | "borderKey"
        | "tintColor"
        | "sequentialId"
      >
    >({
      name: 1,
      party: 1,
      homeState: 1,
      politicalInfluence: 1,
      currentOffice: 1,
      avatarUrl: 1,
      borderKey: 1,
      tintColor: 1,
      sequentialId: 1,
    })
    .sort({ name: 1 })
    .toArray();

  const partyIds = [...new Set(npps.map((n) => n.party).filter(Boolean))];
  const partySeqIds = partyIds.map(Number).filter(Boolean);
  const parties = preloadedParties
    ? preloadedParties
    : partySeqIds.length
      ? await politicalPartiesCollection(db)
          .find({ sequentialId: { $in: partySeqIds }, countryId })
          .toArray()
      : [];
  const partyMap = new Map(
    parties.map((p) => [String(p.sequentialId), { name: p.name, color: p.color }])
  );

  return npps.map((npp) => ({
    ...npp,
    partyName: npp.party ? partyMap.get(npp.party)?.name : undefined,
    partyColor: npp.party ? partyMap.get(npp.party)?.color : undefined,
  }));
}

export async function getRegionNPPs(
  stateId: string,
  countryId: CountryId,
  preloadedParties?: readonly PoliticalParty[]
) {
  try {
    const db = await getDb();
    return await withRegionTtlCache(regionNppsCache, db, `${countryId}:${stateId}`, () =>
      loadRegionNPPs(db, stateId, countryId, preloadedParties)
    );
  } catch (error) {
    logger.error("regionData", "Error fetching region NPPs:", error);
    return [];
  }
}

async function loadRegionOfficials(
  db: Db,
  stateId: string,
  countryId: CountryId,
  preloadedParties?: readonly PoliticalParty[]
) {
  const officials = await electedOfficialsCollection(db)
    // Region ids are not globally unique across countries, so scope the
    // lookup by country as well as by state (ticket-1107).
    .find(
      { state: stateId.toUpperCase(), countryId },
      {
        projection: {
          _id: 1,
          countryId: 1,
          state: 1,
          officeType: 1,
          senateClass: 1,
          chamberClass: 1,
          district: 1,
          constituency: 1,
          constituencyId: 1,
          seatsHeld: 1,
          characterId: 1,
          characterName: 1,
          party: 1,
          isNPP: 1,
          nppId: 1,
          electedAt: 1,
          termEnds: 1,
          isAppointment: 1,
          isActing: 1,
          seatSource: 1,
          whipWithdrawn: 1,
        },
      }
    )
    .sort({ officeType: 1, senateClass: 1, seatsHeld: -1 })
    .toArray();

  // Characters, NPPs, and parties all key off the officials list alone —
  // hydrate them in one round; users then key off the characters.
  const characterIds = officials.filter((o) => o.characterId).map((o) => o.characterId!);
  const nppIds = officials.filter((o) => o.nppId).map((o) => o.nppId!);
  const partyIds = [...new Set(officials.map((o) => o.party).filter(Boolean))] as string[];
  const partySeqIds = partyIds.map(Number).filter(Boolean);
  const [characters, npps, parties] = await Promise.all([
    charactersCollection(db)
      .find({ _id: { $in: characterIds } })
      .project<Pick<Character, "_id" | "userId" | "avatarUrl" | "sequentialId">>({
        userId: 1,
        avatarUrl: 1,
        sequentialId: 1,
      })
      .toArray(),
    nppsCollection(db)
      .find({ _id: { $in: nppIds } })
      .project<
        Pick<NPP, "_id" | "name" | "avatarUrl" | "borderKey" | "tintColor" | "sequentialId">
      >({
        name: 1,
        avatarUrl: 1,
        borderKey: 1,
        tintColor: 1,
        sequentialId: 1,
      })
      .toArray(),
    preloadedParties
      ? Promise.resolve(preloadedParties as PoliticalParty[])
      : partySeqIds.length
        ? politicalPartiesCollection(db)
            .find({ sequentialId: { $in: partySeqIds }, countryId })
            .toArray()
        : Promise.resolve([] as PoliticalParty[]),
  ]);
  const userIds = characters.map((c) => c.userId);
  const users = await usersCollection(db)
    .find({ _id: { $in: userIds } })
    .project<Pick<User, "_id" | "isBanned" | "patreonProfileBorder" | "patreonHighlightColor">>({
      _id: 1,
      isBanned: 1,
      patreonProfileBorder: 1,
      patreonHighlightColor: 1,
    })
    .toArray();
  const bannedUserIds = new Set(users.filter((u) => u.isBanned).map((u) => u._id.toString()));
  const bannedCharacterIds = new Set(
    characters.filter((c) => bannedUserIds.has(c.userId.toString())).map((c) => c._id.toString())
  );
  const charactersWithAvatars = await hydrateCharacterAvatars(db, characters);
  const characterMap = new Map(charactersWithAvatars.map((c) => [c._id.toString(), c]));
  const borderMap = await fetchBordersByUserIds(db, userIds);
  const officialUserBorderMap = new Map(
    users.map((u) => {
      const border = borderMap.get(u._id.toString());
      return [
        u._id.toString(),
        { borderKey: border?.borderKey ?? null, tintColor: border?.tintColor ?? null },
      ];
    })
  );

  const nppMap = new Map(npps.map((n) => [n._id.toString(), n]));

  const partyAbbrev = new Map(
    parties.map((p) => [String(p.sequentialId), p.abbreviation ?? String(p.sequentialId)])
  );
  const partyColorMap = new Map(parties.map((p) => [String(p.sequentialId), p.color]));
  const partyNameMap = new Map(parties.map((p) => [String(p.sequentialId), p.name]));

  const filteredOfficials = officials.map((official) => {
    if (official.characterId && bannedCharacterIds.has(official.characterId.toString())) {
      return {
        ...official,
        characterId: null,
        characterName: undefined,
        party: undefined,
        avatarUrl: undefined,
        borderKey: null,
        tintColor: null,
        partyAbbreviation: undefined,
        partyColor: undefined,
        partyName: undefined,
        characterSequentialId: undefined,
        nppSequentialId: undefined,
      };
    }

    let avatarUrl: string | undefined;
    let characterSequentialId: number | undefined;
    let nppSequentialId: number | undefined;
    let borderKey: string | null = null;
    let tintColor: string | null = null;
    if (official.characterId) {
      const char = characterMap.get(official.characterId.toString());
      avatarUrl = char?.avatarUrl;
      characterSequentialId = char?.sequentialId;
      if (char?.userId) {
        const border = officialUserBorderMap.get(char.userId.toString());
        borderKey = border?.borderKey ?? null;
        tintColor = border?.tintColor ?? null;
      }
    } else if (official.nppId) {
      const npp = nppMap.get(official.nppId.toString());
      avatarUrl = npp?.avatarUrl;
      nppSequentialId = npp?.sequentialId;
      borderKey = npp?.borderKey ?? null;
      tintColor = npp?.tintColor ?? null;
    }
    const partyAbbreviation = official.party
      ? (partyAbbrev.get(official.party) ?? official.party)
      : undefined;
    const partyColor = official.party ? partyColorMap.get(official.party) : undefined;
    const partyName = official.party ? partyNameMap.get(official.party) : undefined;
    const displayName = official.nppId
      ? (nppMap.get(official.nppId.toString())?.name ?? official.characterName)
      : official.characterName;
    return {
      ...official,
      avatarUrl,
      borderKey,
      tintColor,
      partyAbbreviation,
      partyColor,
      partyName,
      characterName: displayName ?? official.characterName,
      characterSequentialId,
      nppSequentialId,
    };
  });

  return filteredOfficials;
}

export async function getRegionOfficials(
  stateId: string,
  countryId: CountryId,
  preloadedParties?: readonly PoliticalParty[]
) {
  try {
    const db = await getDb();
    return await withRegionTtlCache(
      regionOfficialsCache,
      db,
      `${countryId}:${stateId.toUpperCase()}`,
      () => loadRegionOfficials(db, stateId, countryId, preloadedParties)
    );
  } catch (error) {
    logger.error("regionData", "Error fetching region officials:", error);
    return [];
  }
}

// ── Serializers ──

export function serializePartyOrg(
  partyOrg: Awaited<ReturnType<typeof getRegionPartyOrg>>,
  includeChairs: boolean
) {
  return partyOrg.map((po) => {
    return {
      _id: po._id,
      stateId: po.stateId,
      partyId: po.partyId,
      countryId: po.countryId,
      organization: po.organization,
      politicalStrength: po.politicalStrength,
      ...(includeChairs
        ? {
            chairId: po.chairId?.toString() || null,
            viceChairId: po.viceChairId?.toString() || null,
            treasurerId: po.treasurerId?.toString() || null,
            createdAt: po.createdAt?.toISOString() || null,
            updatedAt: po.updatedAt?.toISOString() || null,
          }
        : {}),
      partyName: po.partyName,
      partyAbbreviation: po.partyAbbreviation,
      partyColor: po.partyColor,
      isDefault: po.isDefault,
      chairName: po.chairName,
      chairCharacterId: po.chairCharacterId,
    };
  });
}
