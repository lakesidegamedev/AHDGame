import { isUkLeadershipDurationCountry } from "@/lib/countries/uk/rules/leadershipDuration";
import { logger } from "@/lib/observability/logger";
import { committeeBallotClause, leadershipEligibilityFilters } from "./leadershipVoterFilter";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { processCaucusChairElections } from "@/lib/elections/party/caucusChairElections";
import { getBannedCharacterIds } from "@/lib/utils/bannedCharacters";
import type {
  NationalPartyElection,
  NationalPartyElectionPosition,
  NationalPartyCandidate,
} from "@/lib/db/types/nationalPartyElection";
import type { PoliticalParty } from "@/lib/db/types/party";
import { type CountryId } from "@/lib/constants/countries";
import { createTurnBackedWindow } from "@/lib/time/turnBackedWindow";
import {
  resolveDefaultCycleEndTurn,
  type CycleAnchorCandidate,
} from "@/lib/elections/defaultCycleAnchor";
import { isUserActive } from "@/lib/players/playerActivity";
import { LEADERSHIP_INACTIVE_TURN_THRESHOLD } from "@/lib/elections/party/statePartyElections";
import { insertManyIgnoringDuplicateKey } from "@/lib/elections/duplicateKey";
import {
  notifyNationalMembersElectionsOpenedBatch,
  notifyNationalLeadershipElected,
  notifyNationalLeadershipLost,
  notifyNationalLeadershipRemoved,
  notifyNationalLeadershipVacatedForNewRole,
  notifyNationalLeadershipNotReStood,
  notifyNationalLeadershipVacatedInactive,
} from "./nationalPartyElectionNotifications";
import { applyOptionalCountryScope } from "./nationalPartyElectionScope";

import { applyQuorumAcceleration } from "./nationalPartyQuorum";

export { applyQuorumAcceleration };

export {
  notifyNationalLeadershipAppointed,
  notifyNationalCandidacyDeclared,
} from "./nationalPartyElectionNotifications";

import {
  NATIONAL_ELECTION_DURATION_TURNS,
  NATIONAL_ELECTION_MIN_DURATION_TURNS,
  NATIONAL_ELECTION_MAX_DURATION_TURNS,
  FOUNDING_CHAIR_ELECTION_DURATION_TURNS,
} from "./nationalPartyElectionConstants";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import type { Document } from "mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import { nationalPartyElectionsCollection } from "@/lib/db/repositories/nationalPartyElections";
import { nationalPartyCandidatesCollection } from "@/lib/db/repositories/nationalPartyCandidates";
import { nationalPartyVotesCollection } from "@/lib/db/repositories/nationalPartyVotes";

export {
  NATIONAL_ELECTION_DURATION_TURNS,
  NATIONAL_ELECTION_MIN_DURATION_TURNS,
  NATIONAL_ELECTION_MAX_DURATION_TURNS,
  FOUNDING_CHAIR_ELECTION_DURATION_TURNS,
};
export const NATIONAL_ALL_POSITIONS: NationalPartyElectionPosition[] = [
  "chair",
  "viceChair",
  "treasurer",
];

const POSITION_FIELD: Record<
  NationalPartyElectionPosition,
  "chairId" | "viceChairId" | "treasurerId"
> = {
  chair: "chairId",
  viceChair: "viceChairId",
  treasurer: "treasurerId",
};

// ─── Create Missing ──────────────────────────────────────────────────────────

export async function createMissingNationalElections(
  currentTurn: number,
  durationTurns = NATIONAL_ELECTION_DURATION_TURNS,
  effectiveNow = new Date(),
  countryId?: CountryId,
  providedDb?: Db
): Promise<number> {
  const db = providedDb ?? (await getDb());
  const now = new Date(effectiveNow);

  // Founding branch: while the pre-iteration founding phase is active, parties
  // run accelerated 12-turn elections for every vacant leadership seat (chair,
  // vice-chair, treasurer), waiving the 24h new-character cooldown and the
  // tenure gate so brand-new players can seat a full slate at iteration start.
  if (await isFoundingPhaseActive(db)) {
    return createMissingFoundingLeadershipElections(db, currentTurn, now, countryId);
  }

  // A merged or folded party has no members left to elect anyone.
  const scopedPartiesQuery = applyOptionalCountryScope({ isDefunct: { $ne: true } }, countryId);
  const scopedActiveElectionQuery = applyOptionalCountryScope({ status: "voting" }, countryId);
  // Positions whose most recent election was quorum-accelerated and resolved
  // early still owe the remainder of their natural cycle. Until the original
  // (pre-acceleration) end turn arrives, do NOT recreate them — otherwise the
  // accelerated position (only ever the chair) restarts off-cycle and drifts
  // permanently ahead of the others. At originalEndTurn it recreates alongside
  // viceChair/treasurer, which resolve on that same shared turn.
  const scopedDeferredElectionQuery = applyOptionalCountryScope(
    {
      status: "completed",
      quorumAcceleratedAtTurn: { $exists: true },
      originalEndTurn: { $gt: currentTurn },
    },
    countryId
  );

  const [parties, activeElections, deferredElections] = await Promise.all([
    politicalPartiesCollection(db).find(scopedPartiesQuery).toArray(),
    nationalPartyElectionsCollection(db).find(scopedActiveElectionQuery).toArray(),
    nationalPartyElectionsCollection(db).find(scopedDeferredElectionQuery).toArray(),
  ]);

  // A charter proposer is seated as the party's first chair. Keep that seat
  // out of the first regular election cycle: the cycle opens immediately for
  // vice-chair and treasurer, and the chair race starts after one of those
  // first-cycle elections has completed. Without this guard, the hourly sweep
  // recreates the chair election that ratifyCharter deliberately omits.
  const firstTermChairParties = parties.filter(
    (party) => party.chairId != null && typeof party.createdTurn === "number"
  );
  const firstTermChairPartyKeys = new Set<string>();
  if (firstTermChairParties.length > 0) {
    const foundingPartyIds = firstTermChairParties.map((party) => String(party.sequentialId));
    const completedFirstCycleElections = await nationalPartyElectionsCollection(db)
      .find(
        applyOptionalCountryScope(
          {
            status: "completed",
            position: { $in: ["viceChair", "treasurer"] },
            partyId: { $in: foundingPartyIds },
          },
          countryId
        )
      )
      .toArray();

    for (const election of completedFirstCycleElections) {
      const party = firstTermChairParties.find(
        (candidate) =>
          String(candidate.sequentialId) === election.partyId &&
          (candidate.countryId ?? "US") === (election.countryId ?? "US")
      );
      if (party && election.endTurn >= (party.createdTurn as number)) {
        firstTermChairPartyKeys.add(`${party.countryId ?? "US"}:${party.sequentialId}`);
      }
    }
  }

  // Use countryId:partyId:position as the key to distinguish parties across countries
  const activeSet = new Set(
    activeElections.map((e) => `${e.countryId ?? "US"}:${e.partyId}_${e.position}`)
  );
  // Positions covered by an in-window deferral — treated as already "present"
  // so they are skipped by the create loop below.
  const deferredSet = new Set(
    deferredElections.map((e) => `${e.countryId ?? "US"}:${e.partyId}_${e.position}`)
  );

  // Anchor candidates for the shared default cycle: active elections plus
  // in-window accelerated deferrals (their originalEndTurn is the natural
  // cycle end). Computed once per run, memoized per country, so a party
  // appearing mid-cycle (freshly chartered, or with a lost election) joins
  // the cadence every other default-duration party is on instead of
  // starting its own drifting `currentTurn + duration` cycle.
  const anchorCandidates: CycleAnchorCandidate[] = [...activeElections, ...deferredElections].map(
    (e) => ({
      countryId: e.countryId ?? "US",
      durationTurns: e.durationTurns,
      endTurn: e.endTurn,
      originalEndTurn: e.originalEndTurn,
    })
  );
  const anchorByCountry = new Map<string, number>();
  const cycleDurationFor = (partyCountryId: string): number => {
    let anchor = anchorByCountry.get(partyCountryId);
    if (anchor === undefined) {
      anchor = resolveDefaultCycleEndTurn(anchorCandidates, {
        defaultDurationTurns: durationTurns,
        currentTurn,
        countryId: partyCountryId,
      });
      anchorByCountry.set(partyCountryId, anchor);
    }
    return anchor - currentTurn;
  };

  const toCreate: {
    partyId: string;
    countryId: CountryId;
    position: NationalPartyElectionPosition;
    effectiveDurationTurns: number;
  }[] = [];
  for (const party of parties) {
    const partyCountryId = party.countryId ?? "US";
    const effectiveDurationTurns =
      (isUkLeadershipDurationCountry(partyCountryId)
        ? party.customUkLeadershipDurationTurns
        : undefined) ??
      party.customElectionDurationTurns ??
      cycleDurationFor(partyCountryId);
    for (const position of NATIONAL_ALL_POSITIONS) {
      const key = `${partyCountryId}:${String(party.sequentialId)}_${position}`;
      const firstTermChairIsProtected =
        position === "chair" &&
        party.chairId != null &&
        typeof party.createdTurn === "number" &&
        !firstTermChairPartyKeys.has(`${partyCountryId}:${party.sequentialId}`);
      if (firstTermChairIsProtected) continue;
      if (!activeSet.has(key) && !deferredSet.has(key)) {
        toCreate.push({
          partyId: String(party.sequentialId),
          countryId: partyCountryId,
          position,
          effectiveDurationTurns,
        });
      }
    }
  }

  if (toCreate.length === 0) return 0;

  const elections: Omit<NationalPartyElection, "_id">[] = toCreate.map(
    ({ partyId, countryId, position, effectiveDurationTurns }) => {
      const window = createTurnBackedWindow({
        currentTurn,
        durationTurns: effectiveDurationTurns,
        effectiveNow: now,
      });
      return {
        partyId,
        countryId,
        position,
        status: "voting",
        startTime: window.startTime,
        endTime: window.endTime,
        startTurn: window.startTurn,
        endTurn: window.endTurn,
        durationTurns: effectiveDurationTurns,
        winnerId: null,
        createdAt: now,
        updatedAt: now,
      };
    }
  );

  const inserted = await insertManyIgnoringDuplicateKey(
    nationalPartyElectionsCollection(db),
    elections as NationalPartyElection[]
  );
  if (inserted === 0) return 0;
  // Group positions by party so members get one consolidated notification.
  // All of a party's positions share the same window, so the entry carries
  // the effective duration for the message.
  const byParty = new Map<
    string,
    {
      partyId: string;
      countryId: CountryId;
      positions: NationalPartyElectionPosition[];
      durationTurns: number;
    }
  >();
  for (const { partyId, countryId, position, effectiveDurationTurns } of toCreate) {
    const key = `${countryId}:${partyId}`;
    const entry = byParty.get(key);
    if (entry) {
      entry.positions.push(position);
    } else {
      byParty.set(key, {
        partyId,
        countryId,
        positions: [position],
        durationTurns: effectiveDurationTurns,
      });
    }
  }
  await Promise.all(
    Array.from(byParty.values()).map(({ partyId, countryId, positions, durationTurns }) =>
      notifyNationalMembersElectionsOpenedBatch(partyId, countryId, positions, durationTurns)
    )
  );

  if (toCreate.length > 0) {
    logger.info("NationalPartyElections", `Created ${toCreate.length} missing elections`);
  }

  return toCreate.length;
}

async function isFoundingPhaseActive(db: Db): Promise<boolean> {
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { preIteration: 1 } }
  );
  return gameState?.preIteration?.active === true;
}

/**
 * Founding-phase variant of the create-missing sweep. Spawns an accelerated
 * 12-turn election — marked `founding: true` so the enter/vote routes waive
 * the 24h new-character cooldown and the party-tenure gate — for every vacant
 * leadership seat (chair / vice-chair / treasurer). A party whose race
 * produced no winner (no candidates) gets another shot on the next sweep.
 */
async function createMissingFoundingLeadershipElections(
  db: Db,
  currentTurn: number,
  now: Date,
  countryId?: CountryId
): Promise<number> {
  // A merged or folded party has no members left to elect anyone.
  const scopedPartiesQuery = applyOptionalCountryScope({ isDefunct: { $ne: true } }, countryId);
  const scopedActiveElectionQuery = applyOptionalCountryScope({ status: "voting" }, countryId);

  const [parties, activeElections] = await Promise.all([
    politicalPartiesCollection(db).find(scopedPartiesQuery).toArray(),
    nationalPartyElectionsCollection(db).find(scopedActiveElectionQuery).toArray(),
  ]);

  const activeSet = new Set(
    activeElections.map((e) => `${e.countryId ?? "US"}:${e.partyId}:${e.position}`)
  );

  const toCreate: {
    party: PoliticalParty;
    position: NationalPartyElectionPosition;
  }[] = [];
  for (const party of parties) {
    const partyKey = `${party.countryId ?? "US"}:${String(party.sequentialId)}`;
    for (const position of NATIONAL_ALL_POSITIONS) {
      const field = POSITION_FIELD[position];
      const seated = party[field] != null;
      if (seated) continue;
      if (activeSet.has(`${partyKey}:${position}`)) continue;
      toCreate.push({ party, position });
    }
  }
  if (toCreate.length === 0) return 0;

  const window = createTurnBackedWindow({
    currentTurn,
    durationTurns: FOUNDING_CHAIR_ELECTION_DURATION_TURNS,
    effectiveNow: now,
  });

  const elections: Omit<NationalPartyElection, "_id">[] = toCreate.map(({ party, position }) => ({
    partyId: String(party.sequentialId),
    countryId: party.countryId ?? "US",
    position,
    status: "voting",
    startTime: window.startTime,
    endTime: window.endTime,
    startTurn: window.startTurn,
    endTurn: window.endTurn,
    durationTurns: FOUNDING_CHAIR_ELECTION_DURATION_TURNS,
    founding: true,
    winnerId: null,
    createdAt: now,
    updatedAt: now,
  }));

  const inserted = await insertManyIgnoringDuplicateKey(
    nationalPartyElectionsCollection(db),
    elections as NationalPartyElection[]
  );
  if (inserted === 0) return 0;

  // One notification per party listing every position that just opened.
  const byParty = new Map<
    string,
    { partyId: string; countryId: CountryId; positions: NationalPartyElectionPosition[] }
  >();
  for (const { party, position } of toCreate) {
    const partyId = String(party.sequentialId);
    const country = (party.countryId ?? "US") as CountryId;
    const key = `${country}:${partyId}`;
    const entry = byParty.get(key);
    if (entry) entry.positions.push(position);
    else byParty.set(key, { partyId, countryId: country, positions: [position] });
  }
  await Promise.all(
    Array.from(byParty.values()).map(({ partyId, countryId: cid, positions }) =>
      notifyNationalMembersElectionsOpenedBatch(
        partyId,
        cid,
        positions,
        FOUNDING_CHAIR_ELECTION_DURATION_TURNS,
        { founding: true }
      )
    )
  );

  logger.info(
    "NationalPartyElections",
    `Created ${toCreate.length} founding leadership election(s)`
  );
  return toCreate.length;
}

// ─── Process Completed ───────────────────────────────────────────────────────

export async function processCompletedNationalElections(
  currentTurn: number,
  effectiveNow = new Date(),
  countryId?: CountryId
): Promise<number> {
  const db = await getDb();
  const pending = await nationalPartyElectionsCollection(db)
    .find(
      applyOptionalCountryScope({ status: "voting", endTurn: { $lte: currentTurn } }, countryId),
      { projection: { _id: 1 } }
    )
    .toArray();
  if (pending.length === 0) return 0;
  return withSessionDb(db, (tx) =>
    processCompletedNationalElectionsInTransaction(tx, currentTurn, effectiveNow, countryId)
  );
}

async function processCompletedNationalElectionsInTransaction(
  db: import("mongodb").Db,
  currentTurn: number,
  effectiveNow = new Date(),
  countryId?: CountryId
): Promise<number> {
  const now = new Date(effectiveNow);

  // Turn-based resolution only. The wall-clock endTime branch was removed: under
  // non-hourly turn cadence it resolved elections long before endTurn (see
  // turnBackedWindow.ts). All docs carry endTurn, so no Date fallback is needed.
  const scopedEndedElectionQuery = applyOptionalCountryScope(
    {
      status: "voting",
      endTurn: { $lte: currentTurn },
    },
    countryId
  );
  const endedElections = await nationalPartyElectionsCollection(db)
    .find(scopedEndedElectionQuery)
    .toArray();

  if (endedElections.length === 0) return 0;

  const electionIds = endedElections.map((e) => e._id);
  const partyIds = [...new Set(endedElections.map((e) => e.partyId))];
  const countryIds = [...new Set(endedElections.map((e) => e.countryId ?? "US"))];

  const sequentialPartyIds = partyIds
    .map((id) => Number.parseInt(id, 10))
    .filter((id) => !Number.isNaN(id));

  // Resolve banned characters once so we can drop their candidacies and votes
  // from the tally — defensive against accounts banned before the ban-time
  // cleanup helper shipped (or banned via direct DB edits).
  const bannedCharacterIds = await getBannedCharacterIds(db);
  const bannedVoterObjectIds = [...bannedCharacterIds].map((id) => new ObjectId(id));

  const { voterFilter, candidateFilter } = await leadershipEligibilityFilters(db, endedElections);
  const voteMatch: Record<string, unknown> = { electionId: { $in: electionIds }, ...voterFilter };
  if (bannedVoterObjectIds.length > 0) {
    voteMatch.voterId = { $nin: bannedVoterObjectIds };
  }

  // Parties first: the committee method decides which ballots the tally reads.
  const parties =
    sequentialPartyIds.length > 0
      ? await politicalPartiesCollection(db)
          .find({ sequentialId: { $in: sequentialPartyIds }, countryId: { $in: countryIds } })
          .toArray()
      : ([] as PoliticalParty[]);
  const partyMap = new Map(parties.map((p) => [`${p.countryId ?? "US"}:${p.sequentialId}`, p]));
  const committeeClause = committeeBallotClause(endedElections, (partyId, country) =>
    partyMap.get(`${country}:${partyId}`)
  );
  const tallyMatch = committeeClause ? { $and: [voteMatch, committeeClause] } : voteMatch;

  const [allCandidatesRaw, voteCountsByElection] = await Promise.all([
    nationalPartyCandidatesCollection(db)
      .find({ electionId: { $in: electionIds }, status: "active", ...candidateFilter })
      .toArray(),
    nationalPartyVotesCollection(db)
      .aggregate<{
        electionId: ObjectId;
        candidateId: ObjectId;
        count: number;
        partyInfluenceSum: number;
      }>([
        { $match: tallyMatch },
        { $sort: { votedAt: -1, _id: -1 } },
        {
          $group: {
            _id: { electionId: "$electionId", voterId: "$voterId" },
            candidateId: { $first: "$candidateId" },
            voterPartyInfluence: { $first: "$voterPartyInfluence" },
          },
        },
        {
          $group: {
            _id: { electionId: "$_id.electionId", candidateId: "$candidateId" },
            count: { $sum: 1 },
            partyInfluenceSum: { $sum: { $ifNull: ["$voterPartyInfluence", 0] } },
          },
        },
        {
          $project: {
            electionId: "$_id.electionId",
            candidateId: "$_id.candidateId",
            count: 1,
            partyInfluenceSum: 1,
            _id: 0,
          },
        },
      ])
      .toArray(),
  ]);

  const allCandidates = allCandidatesRaw.filter(
    (c) => !bannedCharacterIds.has(c.characterId.toString())
  );

  const candidatesByElection = new Map<string, NationalPartyCandidate[]>();
  for (const c of allCandidates) {
    const key = c.electionId.toString();
    const list = candidatesByElection.get(key) ?? [];
    list.push(c);
    candidatesByElection.set(key, list);
  }

  // Build per-election sets of active candidate IDs to filter out stale votes.
  // Without this, a withdrawn candidate could "win" if their stored vote count
  // exceeds active candidates' (winnerCand lookup would fail and winnerName = "Unknown").
  const activeCharIdsByElection = new Map<string, Set<string>>();
  for (const c of allCandidates) {
    const key = c.electionId.toString();
    let set = activeCharIdsByElection.get(key);
    if (!set) {
      set = new Set<string>();
      activeCharIdsByElection.set(key, set);
    }
    set.add(c.characterId.toString());
  }

  // Build a map of electionId → whether to use partyInfluence-weighted scoring
  const useInfluenceByElection = new Map<string, boolean>();
  for (const election of endedElections) {
    const party = partyMap.get(`${election.countryId ?? "US"}:${election.partyId}`);
    useInfluenceByElection.set(
      election._id.toString(),
      party?.leadershipElectionMethod === "influence"
    );
  }

  const voteCountsByElectionMap = new Map<string, { candidateId: ObjectId; count: number }[]>();
  for (const v of voteCountsByElection) {
    const key = v.electionId.toString();
    if (!activeCharIdsByElection.get(key)?.has(v.candidateId.toString())) continue;
    const score = useInfluenceByElection.get(key) ? v.partyInfluenceSum : v.count;
    const list = voteCountsByElectionMap.get(key) ?? [];
    list.push({ candidateId: v.candidateId, count: score });
    voteCountsByElectionMap.set(key, list);
  }
  for (const list of voteCountsByElectionMap.values()) {
    list.sort((a, b) => b.count - a.count);
  }

  const electionOps: {
    updateOne: { filter: { _id: ObjectId }; update: { $set: Record<string, unknown> } };
  }[] = [];
  const partyOps: {
    updateOne: { filter: { _id: ObjectId }; update: { $set: Record<string, unknown> } };
  }[] = [];
  const notifications: Promise<unknown>[] = [];
  // Track party chair changes for coalition sync (newChairId may be null when
  // the chair vacates by winning a different office and no one replaces them)
  const chairChanges: { partyOid: ObjectId; newChairId: ObjectId | null }[] = [];

  // First pass: compute winners and queue election-status updates.
  // Party updates are deferred so we can consolidate multiple position changes
  // per party and auto-vacate any other office the winner currently holds.
  type WinningResult = {
    election: NationalPartyElection;
    winnerId: ObjectId;
    winnerName: string;
    candidates: NationalPartyCandidate[];
    topVoteCount: number;
  };
  const winningResults: WinningResult[] = [];
  /**
   * Seats to vacate because the race produced no winner AND the incumbent did
   * not stand for re-election. See the else-branch comment below.
   */
  const unopposedVacancies: {
    party: PoliticalParty;
    position: NationalPartyElectionPosition;
    holderId: ObjectId;
    partyId: string;
  }[] = [];

  for (const election of endedElections) {
    const { partyId, position } = election;
    const key = election._id.toString();
    const candidates = candidatesByElection.get(key) ?? [];
    const voteCounts = voteCountsByElectionMap.get(key) ?? [];

    let winnerId: ObjectId | null = null;
    let winnerName: string | null = null;

    if (candidates.length > 0 && voteCounts.length > 0) {
      const topCount = voteCounts[0].count;
      const tied = voteCounts.filter((v) => v.count === topCount);

      if (tied.length === 1) {
        winnerId = tied[0].candidateId;
      } else {
        const tiedCands = candidates
          .filter((c) => tied.some((t) => t.candidateId.equals(c.characterId)))
          .sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime());
        if (tiedCands.length > 0) winnerId = tiedCands[0].characterId;
      }

      const resolvedWinnerId = winnerId; // capture for closure narrowing
      const winnerCand = candidates.find((c) => c.characterId.equals(resolvedWinnerId!));
      winnerName = winnerCand?.characterName ?? "Unknown";
    }

    electionOps.push({
      updateOne: {
        filter: { _id: election._id },
        update: { $set: { status: "completed", winnerId, updatedAt: now } },
      },
    });

    if (winnerId && winnerName) {
      winningResults.push({
        election,
        winnerId,
        winnerName,
        candidates,
        topVoteCount: voteCounts[0]?.count ?? 0,
      });
    } else {
      // No winner. A mandate is only renewed by standing: an incumbent who did
      // NOT put their name forward loses the seat when the cycle closes, and the
      // seat opens empty for the next cycle (created automatically by
      // createMissingNationalElections). An incumbent who DID stand keeps the seat:
      // an uncontested or unvoted race is not a repudiation.
      const party = partyMap.get(`${election.countryId ?? "US"}:${partyId}`);
      const holderId = party ? (party[POSITION_FIELD[position]] ?? null) : null;
      const incumbentStood =
        holderId != null && candidates.some((c) => c.characterId.equals(holderId));

      if (party && holderId && !incumbentStood) {
        unopposedVacancies.push({ party, position, holderId, partyId });
        logger.info(
          "NationalPartyElections",
          `${partyId} ${position}: no winner and the incumbent did not stand, seat vacated`
        );
      } else {
        logger.info(
          "NationalPartyElections",
          `${partyId} ${position}: no winner, position unchanged`
        );
      }
    }
  }

  // Group winning results by party so multiple position changes for the same
  // party collapse into a single update — required for the cross-position
  // auto-vacate to interact correctly with same-batch winner assignments.
  const resultsByParty = new Map<string, WinningResult[]>();
  for (const r of winningResults) {
    const partyKey = `${r.election.countryId ?? "US"}:${r.election.partyId}`;
    const list = resultsByParty.get(partyKey) ?? [];
    list.push(r);
    resultsByParty.set(partyKey, list);
  }

  for (const [partyKey, results] of resultsByParty) {
    const party = partyMap.get(partyKey);
    if (!party) {
      // Without a matching party doc we can't write updates; log and move on.
      for (const r of results) {
        logger.info(
          "NationalPartyElections",
          `${r.election.partyId} ${r.election.position}: party not found, skipping update`
        );
      }
      continue;
    }

    const setUpdates: Record<string, unknown> = { updatedAt: now };
    const assignedFields = new Set<"chairId" | "viceChairId" | "treasurerId">();
    for (const r of results) {
      const field = POSITION_FIELD[r.election.position];
      setUpdates[field] = r.winnerId;
      assignedFields.add(field);
      if (r.election.position === "chair") {
        chairChanges.push({ partyOid: party._id as ObjectId, newChairId: r.winnerId });
      }
    }

    // Auto-vacate: if a winner currently holds another office in this party
    // (e.g. they were chair and just won vice chair), clear the prior office.
    // Skip fields being assigned by another election in the same batch — that
    // election's winner takes precedence over the vacate.
    for (const r of results) {
      for (const otherPos of NATIONAL_ALL_POSITIONS) {
        if (otherPos === r.election.position) continue;
        const otherField = POSITION_FIELD[otherPos];
        if (assignedFields.has(otherField)) continue;
        const currentHolder = party[otherField];
        if (currentHolder && (currentHolder as ObjectId).equals(r.winnerId)) {
          setUpdates[otherField] = null;
          notifications.push(
            afterCommit(db, () =>
              notifyNationalLeadershipVacatedForNewRole(
                r.winnerId,
                r.election.partyId,
                otherPos,
                r.election.position,
                r.election.countryId
              )
            )
          );
          if (otherPos === "chair") {
            chairChanges.push({ partyOid: party._id as ObjectId, newChairId: null });
          }
        }
      }
    }

    partyOps.push({
      updateOne: { filter: { _id: party._id }, update: { $set: setUpdates } },
    });

    for (const r of results) {
      const { election, winnerId, winnerName, candidates, topVoteCount } = r;
      const { partyId, position } = election;
      const field = POSITION_FIELD[position];
      const previousHolderId = party[field] ?? null;

      notifications.push(
        afterCommit(db, () =>
          notifyNationalLeadershipElected(
            winnerId,
            partyId,
            position,
            winnerName,
            election.countryId
          )
        )
      );
      notifications.push(
        afterCommit(db, () =>
          import("@/lib/achievements")
            .then(async ({ awardAchievement, resolveUserIdFromCharacter }) => {
              const winnerUserId = await resolveUserIdFromCharacter(winnerId);
              if (winnerUserId) await awardAchievement(winnerUserId, "party_leader", winnerId);
            })
            .catch((e) => logger.error("NationalPartyElections", "Achievement check failed:", e))
        )
      );
      if (previousHolderId && !(previousHolderId as ObjectId).equals(winnerId)) {
        notifications.push(
          afterCommit(db, () =>
            notifyNationalLeadershipRemoved(
              previousHolderId as ObjectId,
              partyId,
              position,
              election.countryId
            )
          )
        );
      }
      for (const cand of candidates) {
        if (!cand.characterId.equals(winnerId)) {
          notifications.push(
            afterCommit(db, () =>
              notifyNationalLeadershipLost(
                cand.characterId,
                partyId,
                position,
                cand.characterName,
                winnerName,
                election.countryId
              )
            )
          );
        }
      }
      logger.info(
        "NationalPartyElections",
        `${partyId} ${position}: ${winnerName} elected (${topVoteCount} votes)`
      );
    }
  }

  // Apply the no-winner vacancies. Grouped per party so several seats collapse
  // into one update. Skipped when the holder already won another office in this
  // same batch, because the auto-vacate above already cleared and notified.
  const vacanciesByParty = new Map<string, typeof unopposedVacancies>();
  for (const v of unopposedVacancies) {
    const winnerOfAnotherSeat = winningResults.some(
      (r) =>
        r.election.partyId === v.partyId &&
        (r.election.countryId ?? "US") === (v.party.countryId ?? "US") &&
        r.winnerId.equals(v.holderId)
    );
    if (winnerOfAnotherSeat) continue;
    const key = v.party._id.toString();
    const list = vacanciesByParty.get(key) ?? [];
    list.push(v);
    vacanciesByParty.set(key, list);
  }
  for (const list of vacanciesByParty.values()) {
    const setUpdates: Record<string, unknown> = { updatedAt: now };
    for (const { party, position, holderId, partyId } of list) {
      setUpdates[POSITION_FIELD[position]] = null;
      if (position === "chair") {
        chairChanges.push({ partyOid: party._id as ObjectId, newChairId: null });
      }
      notifications.push(
        afterCommit(db, () =>
          notifyNationalLeadershipNotReStood(holderId, partyId, position, party.countryId)
        )
      );
    }
    partyOps.push({
      updateOne: { filter: { _id: list[0].party._id }, update: { $set: setUpdates } },
    });
  }

  await nationalPartyElectionsCollection(db).bulkWrite(electionOps);

  // Clear only vacancies that existed before this chair election ended. This
  // runs in the same transaction as the election result and ordinary seat write.
  const endedChairs = endedElections.filter((e) => {
    if (e.position !== "chair") return false;
    const party = partyMap.get(`${e.countryId ?? "US"}:${e.partyId}`);
    return !!party?.interimChairVacancy && party.interimChairVacancy.openedAtTurn < e.endTurn;
  });
  if (endedChairs.length) {
    await politicalPartiesCollection<Document>(db).bulkWrite(
      endedChairs.map((election) => ({
        updateOne: {
          filter: {
            countryId: election.countryId,
            sequentialId: Number(election.partyId),
            "interimChairVacancy.openedAtTurn": { $lt: election.endTurn },
          },
          update: [
            {
              $set: {
                chairId: {
                  $cond: [
                    {
                      $and: [
                        { $ne: ["$interimChair", null] },
                        { $eq: ["$chairId", "$interimChair.characterId"] },
                      ],
                    },
                    null,
                    "$chairId",
                  ],
                },
                interimChair: null,
                interimChairVacancy: null,
                updatedAt: now,
              },
            },
          ],
        },
      }))
    );
  }

  // Terminalize the resolved elections' candidacies. The candidate docs are
  // read for the tally above (status:"active"), so this must run afterward.
  // Without it they linger as "active" and trip the per-party unique index,
  // blocking the character from declaring in the next cycle's election
  // ("already running… withdraw first") with no UI path to clear them.
  await nationalPartyCandidatesCollection(db).updateMany(
    { electionId: { $in: electionIds }, status: "active" },
    { $set: { status: "completed", resolvedAt: now } }
  );

  if (partyOps.length > 0) {
    await politicalPartiesCollection(db).bulkWrite(partyOps);
  }

  // A candidate who stood in a no-winner election normally keeps their seat.
  // An interim term still ends, so synchronize the coalition even in that case.
  for (const election of endedChairs) {
    const party = partyMap.get(`${election.countryId ?? "US"}:${election.partyId}`);
    if (party?.chairId && party.interimChair?.characterId.equals(party.chairId)) {
      chairChanges.push({ partyOid: party._id, newChairId: null });
    }
  }

  // Sync coalition chairCharacterId when the leading party's chair changes.
  // If both an "elected" and a "vacated" change exist for the same party
  // (e.g. someone won chair while the previous chair simultaneously vacated by
  // winning VC — impossible today since one person can't be in both batches,
  // but defensive nonetheless), the elected value wins because it's appended
  // first inside the resultsByParty loop above.
  if (chairChanges.length > 0) {
    const finalChair = new Map<string, ObjectId | null>();
    for (const { partyOid, newChairId } of chairChanges) {
      const key = partyOid.toString();
      if (!finalChair.has(key)) finalChair.set(key, newChairId);
    }
    const coalitionOps = Array.from(finalChair.entries()).map(([key, newChairId]) => ({
      updateMany: {
        filter: { chairPartyId: new ObjectId(key) },
        update: { $set: { chairCharacterId: newChairId, updatedAt: now } },
      },
    }));
    await coalitionsCollection<Document>(db).bulkWrite(coalitionOps);
  }

  await Promise.all(notifications);

  if (endedElections.length > 0) {
    logger.info("NationalPartyElections", `Resolved ${endedElections.length} elections`);
  }

  return endedElections.length;
}

export async function vacateInactiveNationalLeadership(
  db: Db,
  currentTurn: number,
  effectiveNow: Date = new Date()
): Promise<number> {
  return withSessionDb(db, (tx) =>
    vacateInactiveNationalLeadershipInTransaction(tx, currentTurn, effectiveNow)
  );
}

async function vacateInactiveNationalLeadershipInTransaction(
  db: Db,
  currentTurn: number,
  effectiveNow: Date = new Date()
): Promise<number> {
  const now = new Date(effectiveNow);

  const parties = await politicalPartiesCollection(db)
    .find({
      $or: [
        { chairId: { $ne: null } },
        { viceChairId: { $ne: null } },
        { treasurerId: { $ne: null } },
      ],
    })
    .toArray();
  if (parties.length === 0) return 0;

  // Collect every distinct holder id, then batch-resolve characters → users.
  const holderIdByHex = new Map<string, ObjectId>();
  for (const party of parties) {
    for (const position of NATIONAL_ALL_POSITIONS) {
      const holder = party[POSITION_FIELD[position]];
      if (holder) holderIdByHex.set(holder.toString(), holder);
    }
  }
  const holderIds = Array.from(holderIdByHex.values());
  if (holderIds.length === 0) return 0;

  const characters = await charactersCollection(db)
    .find({ _id: { $in: holderIds } })
    .project<{ _id: ObjectId; userId: ObjectId }>({ _id: 1, userId: 1 })
    .toArray();
  const userIdByCharHex = new Map<string, ObjectId>();
  for (const c of characters) {
    if (c.userId) userIdByCharHex.set(c._id.toString(), c.userId);
  }

  const userIds = Array.from(
    new Map(Array.from(userIdByCharHex.values()).map((id) => [id.toString(), id])).values()
  );
  const users =
    userIds.length > 0
      ? await usersCollection(db)
          .find({ _id: { $in: userIds } })
          .project<{ _id: ObjectId; lastActivity?: Date; createdAt?: Date }>({
            _id: 1,
            lastActivity: 1,
            createdAt: 1,
          })
          .toArray()
      : [];
  const userByHex = new Map(users.map((u) => [u._id.toString(), u]));

  // Inactive only when char → user resolves AND the user fails the lenient
  // activity check. Missing data → treat as active (never punish gaps).
  const isHolderInactive = (holder: ObjectId): boolean => {
    const userId = userIdByCharHex.get(holder.toString());
    if (!userId) return false;
    const user = userByHex.get(userId.toString());
    if (!user) return false;
    return !isUserActive(
      user.lastActivity,
      user.createdAt,
      now,
      LEADERSHIP_INACTIVE_TURN_THRESHOLD
    );
  };

  const partyOps: {
    updateOne: { filter: { _id: ObjectId }; update: { $set: Record<string, unknown> } };
  }[] = [];
  // Parties whose CHAIR was vacated — their led coalitions need a chair sync.
  const vacatedChairPartyOids: ObjectId[] = [];
  const notifications: Promise<unknown>[] = [];
  let vacated = 0;

  for (const party of parties) {
    const setUpdates: Record<string, unknown> = {};
    for (const position of NATIONAL_ALL_POSITIONS) {
      const field = POSITION_FIELD[position];
      const holder = party[field];
      if (!holder || !isHolderInactive(holder)) continue;
      setUpdates[field] = null;
      vacated += 1;
      if (position === "chair") vacatedChairPartyOids.push(party._id);
      notifications.push(
        afterCommit(db, () =>
          notifyNationalLeadershipVacatedInactive(
            holder,
            String(party.sequentialId),
            position,
            party.countryId
          )
        )
      );
      logger.info(
        "NationalPartyElections",
        `Vacated inactive ${position} for party ${party.sequentialId} ` +
          `(${party.countryId}, holder ${holder.toString()}, turn ${currentTurn})`
      );
    }
    if (Object.keys(setUpdates).length > 0) {
      setUpdates.updatedAt = now;
      partyOps.push({
        updateOne: {
          filter: {
            _id: party._id,
            ...Object.fromEntries(
              Object.keys(setUpdates)
                .filter((key) => key !== "updatedAt")
                .map((key) => [key, party[key as keyof PoliticalParty]])
            ),
          },
          update: { $set: setUpdates },
        },
      });
    }
  }

  if (partyOps.length > 0) {
    const cleared = await politicalPartiesCollection(db).bulkWrite(partyOps);
    if (cleared.matchedCount !== partyOps.length)
      throw new Error("Party leadership changed during inactivity cleanup");
    // Coalition chair follows the party chair (same as the chairChanges sync):
    // when the party chair is vacated for inactivity, null the led coalition's
    // chairCharacterId so it doesn't dangle on a departed leader.
    if (vacatedChairPartyOids.length > 0) {
      await coalitionsCollection<Document>(db).updateMany(
        { chairPartyId: { $in: vacatedChairPartyOids } },
        { $set: { chairCharacterId: null, updatedAt: now } }
      );
    }
    await Promise.all(notifications);
    logger.info(
      "NationalPartyElections",
      `Vacated ${vacated} inactive national leadership seat(s)`
    );
  }

  return vacated;
}

export async function processNationalPartyElections(
  currentTurn: number,
  effectiveNow = new Date()
): Promise<{
  electionsCreated: number;
  electionsCompleted: number;
}> {
  try {
    const electionsCompleted = await processCompletedNationalElections(currentTurn, effectiveNow);
    // Vacate abandoned national leadership BEFORE opening new elections, so the
    // next cycle runs against an empty seat (mirrors the state-party cycle).
    await vacateInactiveNationalLeadership(await getDb(), currentTurn, effectiveNow);
    const electionsCreated = await createMissingNationalElections(
      currentTurn,
      NATIONAL_ELECTION_DURATION_TURNS,
      effectiveNow
    );
    await processCaucusChairElections(currentTurn);
    await applyQuorumAcceleration(currentTurn);
    return { electionsCreated, electionsCompleted };
  } catch (error) {
    logger.error("NationalPartyElections", "Error:", error);
    return { electionsCreated: 0, electionsCompleted: 0 };
  }
}
