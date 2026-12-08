/**
 * Party growth frontier.
 *
 * A party may only grow into regions it already touches. The frontier is the
 * party's live presence set expanded by exactly one adjacency hop, restricted
 * to connecting paths when its current territory is disconnected:
 *
 *   presence(P) = regions holding >=1 member, >=1 elected official, or
 *                 >=1 active NPP of P
 *   frontier(P) = presence(P) UNION neighbours(presence(P))
 *
 * Gates NPP recruitment, NPP relocation and player party-joining. Presence is
 * the same signal `checkPartyPresence` uses, so a recruited NPP extends the
 * frontier and a party expands outward one hop at a time.
 *
 * Party renewal adds re-entry: a region the party held in either of the
 * last two renewal cycles stays in its frontier, so a wipe-out is not a
 * permanent lock-out. Worlds without party renewal have no renewal rows and
 * keep the plain one-hop frontier.
 *
 * Presence is always read LIVE. Never gate on `statePartyOrg.hasPresence` —
 * that cached flag only refreshes on membership events and lags, which is the
 * same reason the Build Org foothold rule re-checks presence live.
 */
import type { Db, ObjectId } from "mongodb";
import { STATE_ADJACENCY, adjacentStates } from "@/lib/constants/stateAdjacency";
import { annexedNeighbours } from "./rules/annexedAdjacency";
import type { Character } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { CountryId } from "@/lib/constants/countries";
import { connectedGrowthFrontier, type TerritoryAdjacency } from "./rules/territory";
import { reentryRegions } from "./rules/partyRenewal";
import { getPartyRenewalStatesCollection } from "@/lib/db/collections/partyRenewalStates";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { isPartyAdjacencyEnabled } from "./adjacencyFlag";
import { partyGrowthRegions } from "./rules/adjacencyGate";

/** Keep paths inside the country's current region set, including transferred regions. */
export function getTerritoryAdjacency(
  countryId: CountryId,
  regions: readonly string[]
): TerritoryAdjacency {
  const graph = STATE_ADJACENCY[countryId] ?? {};
  const live = new Set(regions);
  // A region annexed after the map was seeded (IE Northern Ireland) has no
  // seeded entry; without one it is a detached "unknown" region that no party
  // can ever connect to, so nobody homed there could join anything.
  const withAnnexed = (region: string): readonly string[] | undefined => {
    const annexed = annexedNeighbours(countryId, region, live);
    if (annexed.length === 0) return graph[region];
    return [...new Set([...(graph[region] ?? []), ...annexed])];
  };
  // Keep original neighbor lists so a transferred neighbor does not turn its
  // former neighbor into an explicitly exempt island. Traversals use keys only.
  return Object.fromEntries(
    regions
      .map((region) => [region, withAnnexed(region)] as const)
      .filter((entry): entry is readonly [string, readonly string[]] => entry[1] !== undefined)
  );
}

/**
 * Regions the country's adjacency map lists with no neighbours at all (RU
 * `MOL`). Distinct from unknown regions, which have no entry.
 */
export function isolatedRegions(countryId: CountryId): string[] {
  const map = STATE_ADJACENCY[countryId];
  if (!map) return [];
  return Object.keys(map).filter((id) => map[id]?.length === 0);
}

/**
 * Expand a presence set by exactly one adjacency hop. Pure.
 *
 * A state absent from the country's adjacency map contributes only itself.
 *
 * Deliberately disconnected regions (an explicit empty neighbour list, such
 * as RU MOL) have no land or ferry edge, so one-hop growth could never reach
 * them: a party without a foothold there was locked out for good, and a
 * player homed there could only join parties already present there. Such a
 * region is treated as next to every region, so any party with presence
 * somewhere can grow into it. An empty presence set stays empty.
 */
export function expandFrontier(
  countryId: CountryId,
  presence: Iterable<string>,
  regions?: readonly string[]
): Set<string> {
  const out = new Set<string>();
  const live = regions ? new Set(regions) : null;
  for (const stateId of presence) {
    if (!stateId) continue;
    out.add(stateId);
    for (const neighbour of adjacentStates(countryId, stateId))
      if (!live || live.has(neighbour)) out.add(neighbour);
    // Regions annexed after the map was seeded, when the live set is known.
    if (live)
      for (const neighbour of annexedNeighbours(countryId, stateId, live)) out.add(neighbour);
  }
  if (out.size > 0) {
    for (const isolated of isolatedRegions(countryId))
      if (!live || live.has(isolated)) out.add(isolated);
  }
  return out;
}

/**
 * The gate. Fails OPEN in two cases, both deliberate:
 *
 *   - Empty presence: a party with no members, officials or NPPs has no
 *     geography to violate. Gating it would make it permanently unjoinable and
 *     permanently dead. The first joiner re-anchors it.
 *   - No `stateId`: legacy/seed characters without a home state cannot be
 *     placed. Blocking would hard-lock them out of every party in the game.
 */
export function isInFrontier(
  presence: ReadonlySet<string>,
  frontier: ReadonlySet<string>,
  stateId: string | null | undefined
): boolean {
  if (presence.size === 0) return true;
  if (!stateId) return true;
  return frontier.has(stateId);
}

/** Every region `_id` belonging to `countryId`. */
export async function getCountryRegionIds(db: Db, countryId: CountryId): Promise<string[]> {
  const rows = await statesCollection(db)
    .find({ countryId }, { projection: { _id: 1 } })
    .toArray();
  return rows.map((r) => r._id);
}

/**
 * Live presence set for one party.
 *
 * Scope by region set AND country, accepting legacy rows without countryId.
 * Party sequentialIds and region IDs can both collide across countries, so
 * region scoping alone can import a foreign party's presence. The legacy
 * fallback keeps optional NPP/official country fields backward-compatible.
 * National offices without a state do not establish regional presence.
 */
export async function getPartyPresenceStates(
  db: Db,
  countryId: CountryId,
  partyId: string,
  regionIds?: readonly string[],
  departing?: { characterId?: ObjectId; nppId?: ObjectId }
): Promise<Set<string>> {
  const regions = regionIds ?? (await getCountryRegionIds(db, countryId));
  const regionSet = new Set(regions);
  const inCountry = { $in: [...regions] };
  const countryScope = { $or: [{ countryId }, { countryId: { $exists: false } }] };

  const [memberStates, officialStates, nppStates] = await Promise.all([
    charactersCollection(db).distinct("homeState", {
      ...countryScope,
      party: partyId,
      homeState: inCountry,
      ...(departing?.characterId ? { _id: { $ne: departing.characterId } } : {}),
    }),
    electedOfficialsCollection(db).distinct("state", {
      ...countryScope,
      party: partyId,
      state: inCountry,
      ...(departing?.characterId ? { characterId: { $ne: departing.characterId } } : {}),
      ...(departing?.nppId ? { nppId: { $ne: departing.nppId } } : {}),
    }),
    nppsCollection(db).distinct("homeState", {
      ...countryScope,
      party: partyId,
      retiredAt: null,
      homeState: inCountry,
      ...(departing?.nppId ? { _id: { $ne: departing.nppId } } : {}),
    }),
  ]);

  const presence = new Set<string>();
  for (const value of [...memberStates, ...officialStates, ...nppStates]) {
    if (typeof value === "string" && regionSet.has(value)) presence.add(value);
  }
  return presence;
}

/** `{ presence, frontier }` for one party. */
export async function getPartyFrontier(
  db: Db,
  countryId: CountryId,
  partyId: string,
  regionIds?: readonly string[]
): Promise<{ presence: Set<string>; frontier: Set<string> }> {
  const regions = regionIds ?? (await getCountryRegionIds(db, countryId));
  const presence = await getPartyPresenceStates(db, countryId, partyId, regions);
  const adjacencyEnabled = await isPartyAdjacencyEnabled(db);
  // An empty presence already fails open, so only a present party needs the read.
  const reentry =
    adjacencyEnabled && presence.size > 0
      ? ((await loadReentryRegions(db, countryId, [partyId])).get(partyId) ?? [])
      : [];
  return {
    presence,
    frontier: frontierFromPresence(countryId, presence, regions, reentry, adjacencyEnabled),
  };
}

/**
 * The growth frontier for a presence already in hand, plus any re-entry
 * regions party renewal grants. Pure: the read-side of `getPartyFrontier`,
 * shared with callers that cache presence across several changes.
 */
export function frontierFromPresence(
  countryId: CountryId,
  presence: ReadonlySet<string>,
  regions: readonly string[],
  reentry: readonly string[],
  adjacencyEnabled = true
): Set<string> {
  const frontier = connectedGrowthFrontier(
    presence,
    expandFrontier(countryId, presence, regions),
    getTerritoryAdjacency(countryId, regions)
  );
  if (presence.size > 0) {
    for (const region of reentry) {
      if (regions.includes(region)) frontier.add(region);
    }
  }
  return partyGrowthRegions(frontier, regions, adjacencyEnabled);
}

/** Regions each party may re-enter under party renewal. Empty without renewal rows. */
export async function loadReentryRegions(
  db: Db,
  countryId: CountryId,
  partyIds: readonly string[]
): Promise<Map<string, string[]>> {
  const row = await getPartyRenewalStatesCollection(db).findOne(
    { _id: countryId },
    {
      projection: {
        cycleIndex: 1,
        ...Object.fromEntries(partyIds.map((id) => [`heldRegions.${id}`, 1])),
      },
    }
  );
  const out = new Map<string, string[]>();
  if (!row) return out;
  for (const id of partyIds) {
    const regions = reentryRegions(row.heldRegions?.[id], row.cycleIndex ?? 0);
    if (regions.length > 0) out.set(id, regions);
  }
  return out;
}

/** Batch live presence for a country's parties without expanding adjacency. */
export async function getPartyPresenceMap(
  db: Db,
  countryId: CountryId,
  partyIds: string[],
  regionIds?: readonly string[]
): Promise<Map<string, Set<string>>> {
  if (partyIds.length === 0) return new Map();
  const regions = regionIds ?? (await getCountryRegionIds(db, countryId));
  const party = { $in: partyIds };
  const homeState = { $in: regions };
  const countryScope = { $or: [{ countryId }, { countryId: { $exists: false } }] };
  const [members, officials, npps] = await Promise.all([
    charactersCollection(db)
      .find({ ...countryScope, party, homeState }, { projection: { party: 1, homeState: 1 } })
      .toArray(),
    electedOfficialsCollection(db)
      .find({ ...countryScope, party, state: homeState }, { projection: { party: 1, state: 1 } })
      .toArray(),
    nppsCollection(db)
      .find(
        { ...countryScope, party, homeState, retiredAt: null },
        { projection: { party: 1, homeState: 1 } }
      )
      .toArray(),
  ]);
  const presence = new Map(partyIds.map((id) => [id, new Set<string>()]));
  for (const row of [...members, ...npps]) {
    if (row.homeState) presence.get(row.party)?.add(row.homeState);
  }
  for (const row of officials) {
    if (row.party && row.state) presence.get(row.party)?.add(row.state);
  }
  return presence;
}

/** Batch the same live-presence reads for the character creation party picker. */
export async function getPartyFrontiers(
  db: Db,
  countryId: CountryId,
  partyIds: string[]
): Promise<Map<string, string[] | null>> {
  if (partyIds.length === 0) return new Map();
  const regions = await getCountryRegionIds(db, countryId);
  if (!(await isPartyAdjacencyEnabled(db))) {
    return new Map(partyIds.map((id) => [id, [...regions].sort()]));
  }
  const presence = await getPartyPresenceMap(db, countryId, partyIds, regions);
  const present = [...presence].filter(([, states]) => states.size > 0).map(([id]) => id);
  const reentry = present.length > 0 ? await loadReentryRegions(db, countryId, present) : new Map();
  return new Map(
    [...presence].map(([id, states]) => [
      id,
      states.size === 0
        ? null
        : [
            ...new Set([
              ...connectedGrowthFrontier(
                states,
                expandFrontier(countryId, states, regions),
                getTerritoryAdjacency(countryId, regions)
              ),
              ...(reentry.get(id) ?? []).filter((region: string) => regions.includes(region)),
            ]),
          ].sort(),
    ])
  );
}

/**
 * Shared join guard.
 *
 * Lives here rather than inside `applyCharacterPartyJoin` because that function
 * documents that callers own the guards; both join routes call this so the two
 * paths cannot drift.
 */
export async function canCharacterJoinParty(
  db: Db,
  character: Pick<Character, "homeState">,
  party: Pick<PoliticalParty, "sequentialId" | "name">,
  countryId: CountryId
): Promise<{ ok: true } | { ok: false; error: string }> {
  const regionIds = await getCountryRegionIds(db, countryId);
  // Third fail-open case, alongside the two in `isInFrontier`. The recruitment
  // and relocation paths hand us a region they just proved exists in `states`;
  // a joiner's `homeState` is never validated that way, and regions do get
  // transferred, merged and dissolved. A character left homed in a region that
  // is no longer part of this country cannot be placed on the map at all, and
  // blocking would lock them out of every party in the game rather than just
  // the distant ones. Treat unplaceable the same as homeless: allow.
  if (character.homeState && !regionIds.includes(character.homeState)) {
    return { ok: true };
  }

  const { presence, frontier } = await getPartyFrontier(
    db,
    countryId,
    String(party.sequentialId),
    regionIds
  );
  if (isInFrontier(presence, frontier, character.homeState)) return { ok: true };
  return {
    ok: false,
    error: `${party.name} is not established in or next to your home region, or this region does not help reconnect its disconnected territory. Join an existing or eligible connecting region.`,
  };
}
