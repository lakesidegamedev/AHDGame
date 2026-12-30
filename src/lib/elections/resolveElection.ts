/**
 * resolveElection — Unified election data resolution service.
 *
 * Centralises all candidate fetching, enrichment, phase computation, polling,
 * seat estimation, and full-view tally logic that was previously duplicated
 * across the detail route (/api/elections/[id]) and the country list route
 * (/api/country/[code]/elections).
 *
 * Public entry points:
 *   resolveElection()   - single election (fetches its own data)
 *   resolveElections()  - batch (one round of queries, then _enrichElection)
 *   _enrichElection()   - low-level enrichment on pre-fetched data
 */
import { oneRowPerTurn } from "@/lib/elections/rules/turnSlice";
import { usesCampaignRules } from "@/lib/campaignTargeting/rules";
import { applyStandingAds } from "@/lib/campaignTargeting/standingAds";

import { loadRegionalCampaignCells } from "@/lib/campaignTargeting/audience";
import { isPrimaryEnded } from "@/lib/elections/phases";
import { loadApportionment } from "./apportionment";
import { parseSeatId } from "@/lib/seats/seatId";
import { findVoluntaryWithdrawals } from "@/lib/elections/voluntaryWithdrawal";
import type { Db, ObjectId as MongoObjectId } from "mongodb";
import { ObjectId } from "mongodb";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Character } from "@/lib/db/types/character";
import type { CongressionalDistrict } from "@/lib/db/types/congressionalDistrict";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { GameState } from "@/lib/db/types/gameState";
import type { NPP } from "@/lib/db/types/npp";
import type { NPPEndorsement, PlayerEndorsement } from "@/lib/db/types/nppInfluence";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PrimarySnapshot } from "@/lib/db/types/primarySnapshot";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { getGameTime } from "@/lib/time/gameTime";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import type {
  ElectionResponse,
  ResolveElectionOptions,
  ElectionDeps,
} from "./electionResponseTypes";
import { _enrichElection, fetchDepsForElection } from "./enrichElection";
import { hydrateCharacterAvatars } from "@/lib/character/avatarHydration";
import { adjacentElectionsQuery } from "./adjacentElections";
import {
  DECISIVE_PRESIDENTIAL_ROUND_SORT,
  PRESIDENTIAL_ROUND_ASC_SORT,
} from "./presidentialRounds";
import { resolvedSeatsEstimate } from "@/lib/elections/resolvedSeatsEstimate";
import { buildActiveVisibleNppEndorsementFilter } from "@/lib/nppEndorsements";
import {
  ELECTION_SUMMARY_CHARACTER_PROJECTION,
  ELECTION_SUMMARY_GAME_STATE_PROJECTION,
  ELECTION_SUMMARY_NPP_PROJECTION,
} from "./electionSummaryProjections";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { isElectionRouteSeatId } from "./electionParamResolution";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { playerEndorsementsCollection } from "@/lib/db/repositories/playerEndorsements";
import { nppEndorsementsCollection } from "@/lib/db/repositories/nppEndorsements";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { primarySnapshotsCollection } from "@/lib/db/repositories/primarySnapshots";

export type {
  PollingData,
  SnapshotEntry,
  GeneralVotesData,
  GameStateData,
  ElectionResponse,
  ResolveElectionOptions,
  ElectionDeps,
} from "./electionResponseTypes";

export { computeSeatEstimates } from "./buildPollingData";
export { _enrichElection } from "./enrichElection";

// ---------------------------------------------------------------------------
// isSeatId helper (moved from detail route)
// ---------------------------------------------------------------------------

/**
 * Returns true when `id` looks like a seatId (e.g. "US-senate-PA-1")
 * rather than a 24-character ObjectId hex string.
 */
export function isSeatId(id: string): boolean {
  return isElectionRouteSeatId(id);
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Resolves a single election by ObjectId, seatId, or pre-fetched document.
 *
 * @param db          - MongoDB Db instance
 * @param idOrElection - Election ObjectId string, seatId string, or pre-fetched Election doc
 * @param options      - { view, userId, isAdmin, cycle? }
 * @param cycle        - Optional cycle number (used when looking up by seatId)
 */
export async function resolveElection(
  db: Db,
  idOrElection: string | Election,
  options: ResolveElectionOptions,
  cycle?: number
): Promise<ElectionResponse | null> {
  const isFull = options.view === "full";

  let election: Election | null = null;
  if (typeof idOrElection === "string") {
    const id = idOrElection;
    if (isSeatId(id)) {
      // A snap cancels the regular race for the same seat and cycle. Never let
      // the stable seat URL resolve to that cancelled duplicate; ObjectId URLs
      // remain available for administrative or historical inspection.
      const query: Record<string, unknown> = { seatId: id, status: { $ne: "cancelled" } };
      if (cycle != null) {
        query.cycle = cycle;
        // Two rounds of one presidential race share seatId and cycle. The
        // seat URL shows the deciding round; the first round stays reachable
        // through the runoff's own link and its Previous/Next navigation.
        election = await electionsCollection(db).findOne(query, {
          sort: DECISIVE_PRESIDENTIAL_ROUND_SORT,
        });
      } else {
        const candidates = await electionsCollection(db)
          .find(query)
          .sort({ cycle: -1, ...DECISIVE_PRESIDENTIAL_ROUND_SORT })
          .limit(10)
          .toArray();
        // Priority: active > upcoming > most recent completed
        election =
          candidates.find((e) => e.status === "active") ??
          candidates.find((e) => e.status === "upcoming") ??
          candidates[0] ??
          null;
      }
    } else {
      let oid: MongoObjectId;
      try {
        oid = new ObjectId(id);
      } catch {
        return null; // invalid ObjectId
      }
      election = await electionsCollection(db).findOne({ _id: oid });
    }
  } else {
    election = idOrElection;
  }

  if (!election) return null;

  // Fetch game state and game time in parallel with election deps.
  // Summary views only consume preset/currentYear, so
  // project the read; full view keeps the whole document.
  const [gameState, gameTime, deps, adjacentElections] = await Promise.all([
    isFull
      ? gameStateCollection(db).findOne({ _id: "current" })
      : gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: ELECTION_SUMMARY_GAME_STATE_PROJECTION }
        ),
    getGameTime(),
    fetchDepsForElection(db, election, options.view),
    // Adjacent elections for prev/next navigation (full view only)
    isFull
      ? electionsCollection(db)
          .find(adjacentElectionsQuery(election))
          .sort({ cycle: 1, ...PRESIDENTIAL_ROUND_ASC_SORT })
          .project<{ _id: MongoObjectId; cycle: number; seatId?: string }>({
            _id: 1,
            cycle: 1,
            seatId: 1,
          })
          .toArray()
      : Promise.resolve(null),
  ]);

  const [response, withdrew] = await Promise.all([
    _enrichElection(election, deps, options, gameTime, gameState, db, adjacentElections),
    options.activeCharacterId && ObjectId.isValid(options.activeCharacterId)
      ? findVoluntaryWithdrawals(db, new ObjectId(options.activeCharacterId), [election._id])
      : Promise.resolve(new Set<string>()),
  ]);
  return withdrew.size > 0 ? { ...response, viewerWithdrew: true } : response;
}

// ---------------------------------------------------------------------------
// Batch entry point — resolves multiple elections with one round of DB queries
// ---------------------------------------------------------------------------

/**
 * Resolves multiple elections in batch, fetching all DB dependencies in a
 * single round of queries and then enriching each individually via
 * _enrichElection(). Avoids N+1 queries when rendering election list views.
 *
 * @param db        - MongoDB Db instance
 * @param elections - Pre-fetched Election documents to resolve
 * @param options   - { view, userId, isAdmin }
 */
/** Run one read per election, a batch at a time so a 500-row page cannot drain the pool. */
async function perElectionInBatches<T>(
  electionIds: MongoObjectId[],
  read: (electionId: MongoObjectId) => Promise<T>
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < electionIds.length; i += 25) {
    out.push(...(await Promise.all(electionIds.slice(i, i + 25).map(read))));
  }
  return out;
}

export async function resolveElections(
  db: Db,
  elections: Election[],
  options: ResolveElectionOptions
): Promise<ElectionResponse[]> {
  if (elections.length === 0) return [];

  const { view, userId, isAdmin = false } = options;
  const isFull = view === "full";

  const electionIds = elections.map((e) => e._id);
  const electionIdStrings = new Set(electionIds.map((id) => id.toString()));
  const uniqueCountryIds = [...new Set(elections.map((e) => e.countryId ?? "US"))];

  // ── Step 1: Fetch all candidates across all elections in one query ──────────
  // For completed/resolved elections include all candidates; for active/upcoming
  // only active ones. We handle this by fetching all and filtering per-election
  // during slicing, matching the logic in fetchDepsForElection().
  const allCandidatesRaw = await electionCandidatesCollection(db)
    .find({ electionId: { $in: electionIds } })
    .toArray();

  const completedStatuses = new Set(["completed", "resolved"]);
  const candidatesByElection = new Map<string, ElectionCandidate[]>();
  for (const eid of electionIdStrings) candidatesByElection.set(eid, []);

  const electionStatusMap = new Map(elections.map((e) => [e._id.toString(), e.status]));
  for (const c of allCandidatesRaw) {
    const eid = c.electionId.toString();
    if (!electionIdStrings.has(eid)) continue;
    const status = electionStatusMap.get(eid) ?? "";
    if (!completedStatuses.has(status) && c.status !== "active") continue;
    candidatesByElection.get(eid)!.push(c);
  }

  // ── Step 2: Collect all character IDs and NPP IDs across all candidates ─────
  const allCharIdSet = new Set<string>();
  const allNppIds: MongoObjectId[] = [];

  for (const candidates of candidatesByElection.values()) {
    for (const c of candidates) {
      if (!c.isNPP) allCharIdSet.add(c.characterId.toString());
      if (c.runningMateId) allCharIdSet.add(c.runningMateId.toString());
      if (c.isNPP && c.nppId) allNppIds.push(c.nppId);
    }
  }

  const allCharIds = [...allCharIdSet].map((s) => new ObjectId(s));

  // ── Step 3: Batch-fetch characters, NPPs, parties in parallel ───────────────
  // In full view, also fetch endorsements, campaigns, tallies, snapshots.
  // Also batch-fetch incumbents for single-seat races in one round of queries.
  const SINGLE_SEAT_TYPES = new Set([
    "senate",
    "governor",
    "president",
    "primeMinister",
    "uachtaran",
  ]);
  const hasSingleSeat = elections.some((e) => SINGLE_SEAT_TYPES.has(e.electionType));

  const [
    gameState,
    gameTime,
    charactersRaw,
    npps,
    parties,
    talliesRaw,
    incumbentCharsRaw,
    incumbentNPPsRaw,
  ] = await Promise.all([
    isFull
      ? gameStateCollection(db).findOne({ _id: "current" })
      : gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: ELECTION_SUMMARY_GAME_STATE_PROJECTION }
        ),
    getGameTime(),
    allCharIds.length > 0
      ? charactersCollection(db)
          .find(
            { _id: { $in: allCharIds } },
            isFull ? undefined : { projection: ELECTION_SUMMARY_CHARACTER_PROJECTION }
          )
          .toArray()
      : Promise.resolve([] as Character[]),
    allNppIds.length > 0
      ? nppsCollection(db)
          .find(
            { _id: { $in: allNppIds } },
            isFull ? undefined : { projection: ELECTION_SUMMARY_NPP_PROJECTION }
          )
          .toArray()
      : Promise.resolve([] as NPP[]),
    politicalPartiesCollection(db)
      .find(
        { countryId: { $in: uniqueCountryIds } },
        {
          projection: {
            _id: 1,
            sequentialId: 1,
            countryId: 1,
            name: 1,
            abbreviation: 1,
            color: 1,
            economicPosition: 1,
            socialPosition: 1,
            isMinor: 1,
            dissolvedAt: 1,
          },
        }
      )
      .toArray(),
    electionVoteTalliesCollection(db)
      .find(
        { electionId: { $in: electionIds } },
        isFull
          ? undefined
          : {
              projection: {
                _id: 1,
                electionId: 1,
                totalVotes: 1,
                primaryVotes: 1,
                candidateNames: 1,
                candidateParties: 1,
                seatsEstimate: 1,
                countingMethod: 1,
                finalized: 1,
                primaryResults: 1,
                updatedAt: 1,
              },
            }
      )
      .toArray(),
    hasSingleSeat
      ? charactersCollection(db)
          .find(
            {
              countryId: { $in: uniqueCountryIds },
              "currentOffice.type": { $in: [...SINGLE_SEAT_TYPES] },
            },
            { projection: { _id: 1, name: 1, party: 1, countryId: 1, currentOffice: 1 } }
          )
          .toArray()
      : Promise.resolve([] as Character[]),
    hasSingleSeat
      ? nppsCollection(db)
          .find(
            {
              countryId: { $in: uniqueCountryIds },
              "currentOffice.type": { $in: [...SINGLE_SEAT_TYPES] },
            },
            { projection: { _id: 1, name: 1, party: 1, countryId: 1, currentOffice: 1 } }
          )
          .toArray()
      : Promise.resolve([] as NPP[]),
  ]);

  // Fill empty player portraits with the linked Discord avatar once for the
  // whole batch (one users lookup instead of per election).
  const characters = await hydrateCharacterAvatars(db, charactersRaw);

  const adOwners = new Map(characters.map((character) => [character._id.toString(), character]));
  for (const candidates of candidatesByElection.values()) applyStandingAds(candidates, adOwners);

  const tallyByElection = new Map<string, ElectionVoteTally>(
    talliesRaw.map((t) => [t.electionId.toString(), t])
  );

  const incumbentByElection = new Map<string, { name: string; partyId: string } | null>(
    elections.map((e) => [e._id.toString(), null])
  );
  const allIncumbentHolders = [...incumbentCharsRaw, ...incumbentNPPsRaw];
  // Bucket holders by country+office so each election scans only its own
  // office's holders instead of the full list (was O(elections × holders)).
  const holdersByCountryOffice = new Map<string, typeof allIncumbentHolders>();
  for (const h of allIncumbentHolders) {
    if (!h.currentOffice) continue;
    const key = `${h.countryId ?? "US"}:${h.currentOffice.type}`;
    const bucket = holdersByCountryOffice.get(key) ?? [];
    bucket.push(h);
    holdersByCountryOffice.set(key, bucket);
  }
  for (const election of elections) {
    if (!SINGLE_SEAT_TYPES.has(election.electionType)) continue;
    const isNational =
      election.electionType === "president" ||
      election.electionType === "primeMinister" ||
      election.electionType === "uachtaran";
    const electionCountryId = election.countryId ?? "US";
    const candidatesForOffice =
      holdersByCountryOffice.get(`${electionCountryId}:${election.electionType}`) ?? [];
    const holder = candidatesForOffice.find((h) => {
      if (!h.currentOffice) return false;
      if (h.currentOffice.type !== election.electionType) return false;
      // Cross-country guard: only match holders in the same country as the
      // election. A US presidential election must not match a CN-seated
      // executive (or vice versa). Default missing holder.countryId to "US"
      // for backward compat with legacy character rows.
      if ((h.countryId ?? "US") !== electionCountryId) return false;
      if (!isNational && "state" in h.currentOffice && h.currentOffice.state !== election.state)
        return false;
      if (
        election.electionType === "senate" &&
        election.senateClass != null &&
        "senateClass" in h.currentOffice &&
        h.currentOffice.senateClass !== election.senateClass
      )
        return false;
      return true;
    });
    if (holder)
      incumbentByElection.set(election._id.toString(), {
        name: holder.name,
        partyId: holder.party,
      });
  }

  // ── Step 4 (full view): batch-fetch endorsements, campaigns, snapshots ───────
  const nppEndorsementsByElection = new Map<string, NPPEndorsement[]>();
  const playerEndorsementsByElection = new Map<string, PlayerEndorsement[]>();
  const snapshotsByElection = new Map<string, PrimarySnapshot[]>();
  const campaignsByElection = new Map<string, Campaign[]>();
  let statePartyOrgs: StatePartyOrg[] = [];

  if (isFull) {
    const hasPresident = elections.some((e) => e.electionType === "president");
    const stateIds = [...new Set(elections.map((e) => e.state).filter(Boolean))];
    const stateOrgFilter = hasPresident
      ? {
          countryId: {
            $in: [...new Set(elections.map((e) => e.countryId ?? "US"))],
          },
        }
      : stateIds.length > 0
        ? { stateId: { $in: stateIds } }
        : null;
    const [
      nppEndorsementsRaw,
      playerEndorsementsRaw,
      snapshotsRaw,
      campaignsRaw,
      statePartyOrgsRaw,
    ] = await Promise.all([
      nppEndorsementsCollection(db)
        .find(buildActiveVisibleNppEndorsementFilter({ electionId: { $in: electionIds } }))
        .toArray(),
      playerEndorsementsCollection(db)
        .find({ electionId: { $in: electionIds }, isActive: true })
        .toArray(),
      // Only the last 72 turns per election are kept (see snapsLimited),
      // so cap the fetch in the DB instead of loading full history and
      // slicing in JS. 144 rows: a split turn holds an early and a rest row.
      // One index-bounded read per election: a $group over the $in match
      // loaded every snapshot of every listed race before slicing.
      perElectionInBatches(electionIds, (electionId) =>
        primarySnapshotsCollection(db)
          .find({ electionId })
          .sort({ recordedAt: -1 })
          .limit(144)
          .toArray()
      ).then((perElection) =>
        perElection
          .flat()
          .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime())
      ),
      campaignsCollection(db)
        .find(
          { electionId: { $in: electionIds } },
          { projection: { _id: 1, candidateId: 1, funds: 1, electionId: 1 } }
        )
        .toArray(),
      stateOrgFilter
        ? statePartyOrgCollection(db)
            .find(stateOrgFilter, {
              projection: {
                stateId: 1,
                partyId: 1,
                countryId: 1,
                organization: 1,
                registration: 1,
                primarySurge: 1,
                primaryAllocation: 1,
              },
            })
            .toArray()
        : Promise.resolve([] as StatePartyOrg[]),
    ]);

    statePartyOrgs = statePartyOrgsRaw;

    // Index by election ID
    for (const eid of electionIdStrings) {
      nppEndorsementsByElection.set(eid, []);
      playerEndorsementsByElection.set(eid, []);
      snapshotsByElection.set(eid, []);
      campaignsByElection.set(eid, []);
    }
    for (const e of nppEndorsementsRaw) {
      const eid = e.electionId.toString();
      nppEndorsementsByElection.get(eid)?.push(e);
    }
    for (const e of playerEndorsementsRaw) {
      const eid = e.electionId.toString();
      playerEndorsementsByElection.get(eid)?.push(e);
    }
    for (const s of snapshotsRaw) {
      const eid = s.electionId.toString();
      snapshotsByElection.get(eid)?.push(s);
    }
    for (const c of campaignsRaw) {
      const eid = c.electionId.toString();
      campaignsByElection.get(eid)?.push(c);
    }
  }

  // ── Step 5 (summary view): batch-fetch latest primary snapshot per election ──
  // For full view snapshots are already fetched; pick last per election below.
  const latestSnapshotByElection = new Map<string, PrimarySnapshot>();

  if (!isFull) {
    // One query: sorting on the { electionId, recordedAt } index lets $first
    // run as a DISTINCT_SCAN, reading one row per election rather than all.
    const latestRows = await primarySnapshotsCollection(db)
      .aggregate<{ doc: PrimarySnapshot }>([
        { $match: { electionId: { $in: electionIds } } },
        { $sort: { electionId: 1, recordedAt: -1 } },
        { $group: { _id: "$electionId", doc: { $first: "$$ROOT" } } },
      ])
      .toArray();
    for (const { doc } of latestRows) {
      latestSnapshotByElection.set(doc.electionId.toString(), doc);
    }
  } else {
    // Full view: pick last snapshot per election from the already-fetched array
    for (const [eid, snaps] of snapshotsByElection.entries()) {
      if (snaps.length > 0) {
        latestSnapshotByElection.set(eid, snaps[snaps.length - 1]);
      }
    }
  }

  const regionIdsByCountry = new Map<Election["countryId"], Set<string>>();
  for (const election of elections) {
    const countryId = election.countryId ?? "US";
    const localRegionId = election.seatId ? parseSeatId(election.seatId).localRegionId : undefined;
    if (!localRegionId || election.electionType === "president") continue;
    const ids = regionIdsByCountry.get(countryId) ?? new Set<string>();
    ids.add(localRegionId);
    regionIdsByCountry.set(countryId, ids);
  }
  const regionFilters = [...regionIdsByCountry].map(([countryId, ids]) => ({
    countryId,
    _id: { $in: [...ids] },
  }));
  const shouldBatchHouseDistricts =
    elections.some(
      (e) => countryHasFeature("usElections", e.countryId ?? "US") && e.electionType === "house"
    ) &&
    elections.some(
      (e) =>
        countryHasFeature("usElections", e.countryId ?? "US") &&
        e.electionType === "house" &&
        tallyByElection.get(e._id.toString()) &&
        !resolvedSeatsEstimate(tallyByElection.get(e._id.toString())!, null)
    );
  const houseStates = [
    ...new Set(
      elections
        .filter(
          (e) =>
            countryHasFeature("usElections", e.countryId ?? "US") &&
            e.electionType === "house" &&
            tallyByElection.get(e._id.toString()) &&
            !resolvedSeatsEstimate(tallyByElection.get(e._id.toString())!, null)
        )
        .map((e) => e.state)
    ),
  ];
  const [sharedApportionment, localRegionStates, houseDistricts] = await Promise.all([
    loadApportionment(db, gameState?.preset, gameState?.currentYear),
    regionFilters.length
      ? statesCollection(db)
          .find(
            { $or: regionFilters },
            {
              projection: {
                _id: 1,
                name: 1,
                countryId: 1,
                population: 1,
                cachedEconomicLean: 1,
                cachedSocialLean: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([] as State[]),
    shouldBatchHouseDistricts && houseStates.length
      ? congressionalDistrictsCollection(db)
          .find(
            { countryId: "US", stateId: { $in: houseStates } },
            {
              projection: {
                _id: 1,
                countryId: 1,
                stateId: 1,
                index: 1,
                squares: 1,
                netLean: 1,
                greyShare: 1,
                holderCharacterId: 1,
                holderNppId: 1,
                holderParty: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve(undefined),
  ]);
  const localRegionByCountryAndId = new Map(
    localRegionStates.map((state) => [`${state.countryId ?? "US"}:${state._id}`, state])
  );

  // ── Step 6: Build per-election deps and enrich ──────────────────────────────
  // _enrichElection() does its own internal DB query for myCharId in full view
  // (one query per election). In summary mode userId is effectively ignored
  // inside _enrichElection() (the myCharId branch is guarded by `isFull`), so
  // there is no redundant query in summary mode.
  //
  // If the per-election myCharId lookup becomes a perf concern in full-view
  // list pages, refactor _enrichElection() to accept an optional myCharId
  // parameter and pre-fetch it once here.

  const advertisedRegions = [
    ...new Set(
      elections
        .filter(
          (election) =>
            election.status === "active" &&
            election.electionType !== "president" &&
            !isPrimaryEnded(election, gameTime.currentTurn, gameTime) &&
            candidatesByElection
              .get(election._id.toString())
              ?.some((candidate) => candidate.targetedAds?.length)
        )
        .map((election) => election.state)
    ),
  ];
  const campaignCellsByRegion = advertisedRegions.length
    ? await loadRegionalCampaignCells(
        db,
        await statesCollection(db)
          .find({
            countryId: { $in: uniqueCountryIds },
            $or: [
              { _id: { $in: advertisedRegions } },
              {
                countryId: {
                  $in: elections
                    .filter((e) => e.state === e.countryId && advertisedRegions.includes(e.state))
                    .map((e) => e.countryId),
                },
              },
            ],
          })
          .toArray(),
        new Set(
          elections.filter((e) => !usesCampaignRules(e)).map((e) => `${e.countryId}:${e.state}`)
        )
      )
    : new Map();

  // Converted once: every election scans these lists, and ObjectId to string
  // per row per election dominated the batch.
  const characterIdStrings = characters.map((c) => c._id.toString());
  const nppIdStrings = npps.map((n) => n._id.toString());
  const results: ElectionResponse[] = await Promise.all(
    elections.map((election) => {
      const eid = election._id.toString();
      const candidates = candidatesByElection.get(eid) ?? [];
      // Scope characters and NPPs to this election's candidates
      const candidateCharIds = new Set(
        candidates.filter((c) => !c.isNPP).map((c) => c.characterId.toString())
      );
      const runningMateCharIds = new Set(
        candidates.filter((c) => c.runningMateId).map((c) => c.runningMateId!.toString())
      );
      const electionCharIds = new Set([...candidateCharIds, ...runningMateCharIds]);
      const electionNppIds = new Set(
        candidates.filter((c) => c.isNPP && c.nppId).map((c) => c.nppId!.toString())
      );

      const electionChars = characters.filter((_, i) => electionCharIds.has(characterIdStrings[i]));
      const electionNpps = npps.filter((_, i) => electionNppIds.has(nppIdStrings[i]));
      // Parties: scoped by countryId (already filtered globally, subset by country)
      const electionCountryId = election.countryId ?? "US";
      const electionParties = parties.filter((p) => (p.countryId ?? "US") === electionCountryId);

      const snapsForElection = snapshotsByElection.get(eid) ?? [];
      // Limit snapshot history to last 72 entries (matching single-election logic)
      // A split turn holds an early and a rest row; keep one per turn.
      const snapsLimited = isFull ? oneRowPerTurn(snapsForElection).slice(-72) : [];

      const deps: ElectionDeps = {
        apportionment: sharedApportionment,
        ...(houseDistricts ? { preloadedDistricts: houseDistricts } : {}),
        localRegionState: election.seatId
          ? (localRegionByCountryAndId.get(
              `${electionCountryId}:${parseSeatId(election.seatId).localRegionId}`
            ) ?? null)
          : null,
        campaignCells:
          campaignCellsByRegion.get(
            `${electionCountryId}:${election.state}${usesCampaignRules(election) ? "" : ":0"}`
          ) ?? null,
        candidates,
        characters: electionChars,
        npps: electionNpps,
        parties: electionParties,
        nppEndorsements: nppEndorsementsByElection.get(eid) ?? [],
        playerEndorsements: playerEndorsementsByElection.get(eid) ?? [],
        snapshots: snapsLimited,
        statePartyOrgs,
        campaigns: campaignsByElection.get(eid) ?? [],
        tally: tallyByElection.get(eid) ?? null,
        latestPrimarySnapshot: latestSnapshotByElection.get(eid) ?? null,
        incumbent: incumbentByElection.get(eid) ?? null,
      };

      // In list mode, no prev/next navigation is needed
      return _enrichElection(
        election,
        deps,
        {
          view,
          userId,
          isAdmin,
          activeCharacterId: options.activeCharacterId,
          includeMomentum: options.includeMomentum,
        },
        gameTime,
        gameState,
        db
      );
    })
  );

  // Every candidacy row is already loaded, so the viewer's voluntary
  // withdrawals cost no extra query.
  const { activeCharacterId } = options;
  if (!activeCharacterId) return results;
  const withdrewFrom = new Set(
    allCandidatesRaw
      .filter(
        (c) =>
          c.status === "withdrawn" &&
          c.withdrawnBy === "candidate" &&
          c.characterId.toString() === activeCharacterId
      )
      .map((c) => c.electionId.toString())
  );
  return withdrewFrom.size > 0
    ? results.map((r) => (withdrewFrom.has(r.id) ? { ...r, viewerWithdrew: true } : r))
    : results;
}
