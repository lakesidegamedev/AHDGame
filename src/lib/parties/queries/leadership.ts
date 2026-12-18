import { ObjectId, type Db } from "mongodb";
import { getAuthUserWithCharacter, type AuthUserWithCharacter } from "@/lib/auth";
import { isInNewCharacterCooldown } from "@/lib/auth/newCharacterCooldown";
import { getLeadershipEligibility } from "@/lib/parties/leadershipTenure";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { getEligibleVoterSet } from "@/lib/parties/proposals";
import { committeeElectorate } from "@/lib/elections/party/leadershipVoterFilter";
import {
  COMMITTEE_ELECTION_DURATION_TURNS,
  COMMITTEE_SIZE,
} from "@/lib/elections/party/nationalCommitteeElections";
import { NATIONAL_ALL_POSITIONS } from "@/lib/elections/party/nationalPartyElections";
import { getPartyRoleLabel } from "@/lib/parties/partyRoleLabels";
import {
  CANONICAL_VOTING_ELECTION_SORT,
  pickCanonicalVotingElectionPerKey,
} from "@/lib/elections/canonicalVotingElection";
import { getBannedCharacterIds } from "@/lib/utils/bannedCharacters";
import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import type {
  NationalCommitteeCandidate,
  NationalCommitteeElection,
  NationalCommitteeVote,
} from "@/lib/db/types/nationalCommitteeElection";
import type {
  NationalPartyCandidate,
  NationalPartyElection,
  NationalPartyElectionPosition,
  NationalPartyVote,
} from "@/lib/db/types/nationalPartyElection";
import type { PoliticalParty } from "@/lib/db/types/party";
import type {
  CommitteeData,
  CommitteeElection,
  NationalElectionsState,
} from "@/lib/parties/dto/partyView";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";
import { nationalPartyElectionsCollection } from "@/lib/db/repositories/nationalPartyElections";
import { nationalPartyCandidatesCollection } from "@/lib/db/repositories/nationalPartyCandidates";
import { nationalCommitteeCandidatesCollection } from "@/lib/db/repositories/nationalCommitteeCandidates";
import { nationalPartyVotesCollection } from "@/lib/db/repositories/nationalPartyVotes";
import { nationalCommitteeVotesCollection } from "@/lib/db/repositories/nationalCommitteeVotes";
import { nationalCommitteeElectionsCollection } from "@/lib/db/repositories/nationalCommitteeElections";

async function getOptionalViewer(): Promise<AuthUserWithCharacter | null> {
  try {
    return await getAuthUserWithCharacter();
  } catch {
    return null;
  }
}

export async function getNationalPartyElectionState(
  db: Db,
  party: PoliticalParty
): Promise<NationalElectionsState> {
  const partyId = String(party.sequentialId);
  const partyCountryId = party.countryId ?? "US";
  // The viewer, the voting races, the banned-seat check and the banned-voter set
  // do not depend on each other, so they are read together.
  const [authUser, activeElections, , bannedCharacterIds] = await Promise.all([
    getOptionalViewer(),
    nationalPartyElectionsCollection(db)
      .find({
        partyId,
        countryId: partyCountryId,
        position: { $in: NATIONAL_ALL_POSITIONS },
        status: "voting",
      })
      .toArray(),
    // A banned account no longer holds its seat.
    vacateBannedOfficerSeats(db, party),
    getBannedCharacterIds(db),
  ]);
  const isMember =
    authUser?.character?.party === partyId && authUser?.character?.countryId === partyCountryId;
  // Founding elections (the accelerated 12-turn chair race at iteration start)
  // waive the 24h new-character cooldown and the party-tenure gate — the
  // enter/vote routes enforce the same waiver server-side.
  const hasFoundingElection = activeElections.some((election) => election.founding === true);

  // `canRun` keeps the membership gate but not the 24h new-character
  // cooldown, which is surfaced via `runCooldownUntil` so the panel can show
  // a disabled Run button with a countdown. `canVote` keeps the cooldown gate
  // to preserve "no votes during cooldown" UX (routes enforce it server-side).
  //
  // The election method decides who VOTES, never who runs. Each method is
  // described to players purely as an electorate rule, and the enter route
  // enforces no method restriction, so gating `canRun` on it disagreed with
  // both the copy and the server.
  let canRun = !!isMember;
  let canVote = !!isMember;
  let runCooldownUntil: string | null = null;
  if (isMember && authUser?.character && !hasFoundingElection) {
    if (party.leadershipElectionMethod === "committee") {
      const eligible = getEligibleVoterSet(party);
      if (!eligible.has(authUser.character._id.toString())) {
        canVote = false;
      }
    }
    if (canRun) {
      const userDoc = await usersCollection<Document>(db).findOne(
        { _id: new ObjectId(authUser.userId) },
        { projection: { createdAt: 1 } }
      );
      const cooldown = isInNewCharacterCooldown({
        userCreatedAt: (userDoc?.createdAt as Date | undefined) ?? new Date(0),
        characterCreatedAt: authUser.character.createdAt,
        partyJoinedAt: authUser.character.partyJoinedAt,
        includePartyJoinedAt: false,
      });
      if (cooldown.blocked) {
        runCooldownUntil = cooldown.unblockAt.toISOString();
        canVote = false;
      }
      // Turn-based party-tenure gate (leadershipTenure.ts). Like the
      // committee-method ineligibility above, an under-tenured member is
      // disabled from both running and voting (the enter/vote routes enforce
      // this server-side too). Pre-disabling avoids a click-then-403.
      const currentTurn = await getCurrentTurn(db);
      if (!getLeadershipEligibility(authUser.character, currentTurn, partyId).eligible) {
        canRun = false;
        canVote = false;
      }
    }
  } else if (isMember && authUser?.character && party.leadershipElectionMethod === "committee") {
    // Committee-method restriction still applies during founding elections —
    // to the ballot only, same as above.
    const eligible = getEligibleVoterSet(party);
    if (!eligible.has(authUser.character._id.toString())) {
      canVote = false;
    }
  }

  const holderMap: Record<NationalPartyElectionPosition, string | null> = {
    chair: party.chairId?.toString() ?? null,
    viceChair: party.viceChairId?.toString() ?? null,
    treasurer: party.treasurerId?.toString() ?? null,
  };

  const canonicalActiveElections = pickCanonicalVotingElectionPerKey(
    activeElections,
    (election) => election.position
  );
  const activePositions = new Set(canonicalActiveElections.map((election) => election.position));
  const missingPositions = NATIONAL_ALL_POSITIONS.filter(
    (position) => !activePositions.has(position)
  );

  const completedElections =
    missingPositions.length === 0
      ? []
      : await nationalPartyElectionsCollection(db)
          .aggregate<NationalPartyElection>([
            {
              $match: {
                partyId,
                countryId: partyCountryId,
                position: { $in: missingPositions },
                status: { $in: ["completed", "cancelled"] },
              },
            },
            { $sort: { endTime: -1 } },
            { $group: { _id: "$position", doc: { $first: "$$ROOT" } } },
            { $replaceRoot: { newRoot: "$doc" } },
          ])
          .toArray();

  const electionByPosition = new Map<NationalPartyElectionPosition, NationalPartyElection>();
  for (const election of canonicalActiveElections) {
    electionByPosition.set(election.position, election);
  }
  for (const election of completedElections) {
    if (!electionByPosition.has(election.position)) {
      electionByPosition.set(election.position, election);
    }
  }

  const electionIds = [...electionByPosition.values()].map((election) => election._id);
  if (electionIds.length === 0) {
    return {
      elections: { chair: null, viceChair: null, treasurer: null },
      currentHolders: holderMap,
      canVote,
      canRun,
      runCooldownUntil,
      userVotes: { chair: null, viceChair: null, treasurer: null },
      isCandidate: { chair: false, viceChair: false, treasurer: false },
      leadershipElectionMethod: party.leadershipElectionMethod,
    };
  }

  const activeElectionIds = canonicalActiveElections.map((election) => election._id);
  const voteMatch: Record<string, unknown> = { electionId: { $in: electionIds } };
  const bannedVoterObjectIds = [...bannedCharacterIds].map((id) => new ObjectId(id));
  if (bannedVoterObjectIds.length > 0) {
    voteMatch.voterId = { $nin: bannedVoterObjectIds };
  }
  // Open committee-method races show only the ballots the tally will count.
  // Finished races keep the result they were decided on.
  const electorate = committeeElectorate(party);
  if (electorate && activeElectionIds.length > 0) {
    voteMatch.$or = [
      { electionId: { $nin: activeElectionIds } },
      { electionId: { $in: activeElectionIds }, voterId: { $in: electorate } },
    ];
  }

  const [allCandidatesRaw, allVoteCounts, allUserVotes] = await Promise.all([
    nationalPartyCandidatesCollection(db)
      // electionIds spans active (voting) AND most-recent completed elections for
      // missing positions. Resolved elections terminalize candidacies to
      // "completed", so include those (and "active") while excluding player
      // withdrawals — otherwise concluded-race results render with no candidates.
      .find({ electionId: { $in: electionIds }, status: { $ne: "withdrawn" } })
      .toArray(),
    nationalPartyVotesCollection(db)
      .aggregate<{
        electionId: ObjectId;
        candidateId: ObjectId;
        count: number;
        partyInfluenceSum: number;
      }>([
        { $match: voteMatch },
        {
          $group: {
            _id: { electionId: "$electionId", candidateId: "$candidateId" },
            count: { $sum: 1 },
            partyInfluenceSum: { $sum: { $ifNull: ["$voterPartyInfluence", 0] } },
          },
        },
        {
          $project: {
            _id: 0,
            electionId: "$_id.electionId",
            candidateId: "$_id.candidateId",
            count: 1,
            partyInfluenceSum: 1,
          },
        },
      ])
      .toArray(),
    authUser?.character && activeElectionIds.length > 0
      ? nationalPartyVotesCollection(db)
          .find({ electionId: { $in: activeElectionIds }, voterId: authUser.character._id })
          .toArray()
      : Promise.resolve([] as NationalPartyVote[]),
  ]);

  const allCandidates = allCandidatesRaw.filter(
    (candidate) => !bannedCharacterIds.has(candidate.characterId.toString())
  );
  const candidateCharacterIds = [
    ...new Set(allCandidates.map((candidate) => candidate.characterId)),
  ];
  const candidateCharacters =
    candidateCharacterIds.length === 0
      ? []
      : await charactersCollection(db)
          .find(
            { _id: { $in: candidateCharacterIds } },
            { projection: { _id: 1, sequentialId: 1, avatarUrl: 1, userId: 1 } }
          )
          .toArray();
  const candidateBorders = await fetchBordersByUserIds(
    db,
    candidateCharacters.flatMap((character) => (character.userId ? [character.userId] : []))
  );
  const charProfileMap = new Map(
    candidateCharacters.map((character) => {
      const border = character.userId
        ? candidateBorders.get(character.userId.toString())
        : undefined;
      return [
        character._id.toString(),
        {
          sequentialId: character.sequentialId,
          avatarUrl: character.avatarUrl ?? null,
          borderKey: border?.borderKey ?? null,
          tintColor: border?.tintColor ?? null,
        },
      ] as const;
    })
  );

  const candidatesByElection = new Map<string, NationalPartyCandidate[]>();
  for (const candidate of allCandidates) {
    const key = candidate.electionId.toString();
    const list = candidatesByElection.get(key) ?? [];
    list.push(candidate);
    candidatesByElection.set(key, list);
  }

  const activeCharIdsByElection = new Map<string, Set<string>>();
  for (const candidate of allCandidates) {
    const electionId = candidate.electionId.toString();
    const activeCandidateIds = activeCharIdsByElection.get(electionId) ?? new Set<string>();
    activeCandidateIds.add(candidate.characterId.toString());
    activeCharIdsByElection.set(electionId, activeCandidateIds);
  }

  const useInfluence = party.leadershipElectionMethod === "influence";
  const voteCountMap = new Map<string, Map<string, number>>();
  const totalVotesByElection = new Map<string, number>();
  for (const vote of allVoteCounts) {
    const electionId = vote.electionId.toString();
    const candidateId = vote.candidateId.toString();
    if (!activeCharIdsByElection.get(electionId)?.has(candidateId)) continue;
    const score = useInfluence ? vote.partyInfluenceSum : vote.count;
    const electionVotes = voteCountMap.get(electionId) ?? new Map<string, number>();
    electionVotes.set(candidateId, score);
    voteCountMap.set(electionId, electionVotes);
    totalVotesByElection.set(electionId, (totalVotesByElection.get(electionId) ?? 0) + score);
  }

  const userVoteByElection = new Map(
    allUserVotes.map((vote) => [vote.electionId.toString(), vote] as const)
  );

  const elections: NationalElectionsState["elections"] = {
    chair: null,
    viceChair: null,
    treasurer: null,
  };
  const userVotes: NationalElectionsState["userVotes"] = {
    chair: null,
    viceChair: null,
    treasurer: null,
  };
  const isCandidate: NationalElectionsState["isCandidate"] = {
    chair: false,
    viceChair: false,
    treasurer: false,
  };

  for (const position of NATIONAL_ALL_POSITIONS) {
    const election = electionByPosition.get(position);
    if (!election) continue;

    const electionId = election._id.toString();
    const candidates = candidatesByElection.get(electionId) ?? [];
    const electionVoteMap = voteCountMap.get(electionId) ?? new Map<string, number>();
    const totalVotes = totalVotesByElection.get(electionId) ?? 0;
    const candidateDisplay = candidates
      .map((candidate) => {
        const profile = charProfileMap.get(candidate.characterId.toString());
        return {
          id: candidate._id.toString(),
          characterId: candidate.characterId.toString(),
          characterName: candidate.characterName,
          voteCount: electionVoteMap.get(candidate.characterId.toString()) ?? 0,
          isCurrentHolder: candidate.characterId.toString() === holderMap[position],
          sequentialId: profile?.sequentialId,
          avatarUrl: profile?.avatarUrl ?? null,
          borderKey: profile?.borderKey ?? null,
          tintColor: profile?.tintColor ?? null,
        };
      })
      .sort((left, right) => right.voteCount - left.voteCount || left.id.localeCompare(right.id));

    const winnerName = election.winnerId
      ? (candidates.find((candidate) => candidate.characterId.equals(election.winnerId))
          ?.characterName ?? null)
      : null;

    elections[position] = {
      id: electionId,
      position,
      positionLabel: getPartyRoleLabel(partyCountryId, position, party.leadershipTitles),
      status: election.status,
      startTime: election.startTime.toISOString(),
      endTime: election.endTime.toISOString(),
      startTurn: election.startTurn,
      endTurn: election.endTurn,
      durationTurns: election.durationTurns,
      candidates: candidateDisplay,
      totalVotes,
      winnerId: election.winnerId?.toString() ?? null,
      winnerName,
    };

    if (authUser?.character && election.status === "voting") {
      const vote = userVoteByElection.get(electionId);
      if (vote) {
        const votedCandidate = candidates.find((candidate) =>
          candidate.characterId.equals(vote.candidateId)
        );
        userVotes[position] = {
          candidateId: vote.candidateId.toString(),
          candidateName: votedCandidate?.characterName ?? "Unknown",
        };
      }
      isCandidate[position] = candidates.some((candidate) =>
        candidate.characterId.equals(authUser.character!._id)
      );
    }
  }

  return {
    elections,
    currentHolders: holderMap,
    canVote,
    canRun,
    runCooldownUntil,
    userVotes,
    isCandidate,
    leadershipElectionMethod: party.leadershipElectionMethod,
  };
}

export async function getNationalCommitteeState(
  db: Db,
  party: PoliticalParty
): Promise<CommitteeData> {
  const authUser = await getOptionalViewer();
  const partyId = String(party.sequentialId);
  const partyCountryId = party.countryId ?? "US";
  const isMember =
    authUser?.character?.party === partyId && authUser?.character?.countryId === partyCountryId;
  const bannedCharacterIds = await getBannedCharacterIds(db);

  // Committee path uses the default `includePartyJoinedAt: true`, matching
  // the cooldown gate in the committee/enter route.
  let runCooldownUntil: string | null = null;
  if (isMember && authUser?.character) {
    const userDoc = await usersCollection<Document>(db).findOne(
      { _id: new ObjectId(authUser.userId) },
      { projection: { createdAt: 1 } }
    );
    const cooldown = isInNewCharacterCooldown({
      userCreatedAt: (userDoc?.createdAt as Date | undefined) ?? new Date(0),
      characterCreatedAt: authUser.character.createdAt,
      partyJoinedAt: authUser.character.partyJoinedAt,
    });
    if (cooldown.blocked) {
      runCooldownUntil = cooldown.unblockAt.toISOString();
    }
  }

  const committeeIds = party.committeeIds || [];
  const committeeMemberCharacters =
    committeeIds.length === 0
      ? []
      : (
          await charactersCollection(db)
            .find({ _id: { $in: committeeIds } })
            .toArray()
        )
          .filter((member) => !bannedCharacterIds.has(member._id.toString()))
          .sort(
            (left, right) =>
              committeeIds.findIndex((id) => id.equals(left._id)) -
              committeeIds.findIndex((id) => id.equals(right._id))
          );
  const committeeMemberBorders = await fetchBordersByUserIds(
    db,
    committeeMemberCharacters.flatMap((member) => (member.userId ? [member.userId] : []))
  );
  const committeeMembers = committeeMemberCharacters.map((member) => {
    const border = member.userId ? committeeMemberBorders.get(member.userId.toString()) : undefined;
    return {
      id: member.sequentialId?.toString() ?? member._id.toString(),
      sequentialId: member.sequentialId,
      name: member.name,
      avatarUrl: member.avatarUrl,
      borderKey: border?.borderKey ?? null,
      tintColor: border?.tintColor ?? null,
    };
  });

  const election =
    (await nationalCommitteeElectionsCollection(db).findOne(
      { partyId, countryId: partyCountryId, status: "voting" },
      { sort: CANONICAL_VOTING_ELECTION_SORT }
    )) ??
    (await nationalCommitteeElectionsCollection(db).findOne(
      { partyId, countryId: partyCountryId, status: { $in: ["completed", "cancelled"] } },
      { sort: { endTime: -1 } }
    ));

  let electionDisplay: CommitteeElection | null = null;
  let userVotes: string[] = [];
  let isCandidate = false;

  if (election) {
    const candidatesRaw = await nationalCommitteeCandidatesCollection(db)
      // `election` may be the most-recent completed/cancelled one (display
      // fallback). Resolved elections terminalize candidacies to "completed",
      // so include those (and "active") while excluding player withdrawals.
      .find({ electionId: election._id, status: { $ne: "withdrawn" } })
      .toArray();
    const candidates = candidatesRaw.filter(
      (candidate) => !bannedCharacterIds.has(candidate.characterId.toString())
    );

    const candidateCharacters =
      candidates.length === 0
        ? []
        : await charactersCollection(db)
            .find(
              { _id: { $in: [...new Set(candidates.map((candidate) => candidate.characterId))] } },
              { projection: { _id: 1, sequentialId: 1, avatarUrl: 1, userId: 1 } }
            )
            .toArray();
    const candidateBorders = await fetchBordersByUserIds(
      db,
      candidateCharacters.flatMap((character) => (character.userId ? [character.userId] : []))
    );
    const charProfileMap = new Map(
      candidateCharacters.map((character) => {
        const border = character.userId
          ? candidateBorders.get(character.userId.toString())
          : undefined;
        return [
          character._id.toString(),
          {
            sequentialId: character.sequentialId,
            avatarUrl: character.avatarUrl ?? null,
            borderKey: border?.borderKey ?? null,
            tintColor: border?.tintColor ?? null,
          },
        ] as const;
      })
    );

    const votesRaw = await nationalCommitteeVotesCollection(db)
      .find({ electionId: election._id })
      .toArray();
    const votes = votesRaw.filter((vote) => !bannedCharacterIds.has(vote.voterId.toString()));
    const activeCandidateIds = new Set(
      candidates.map((candidate) => candidate.characterId.toString())
    );
    const voteCountMap = new Map<string, number>();
    for (const vote of votes) {
      for (const candidateId of vote.candidateIds) {
        const key = candidateId.toString();
        if (!activeCandidateIds.has(key)) continue;
        voteCountMap.set(key, (voteCountMap.get(key) ?? 0) + 1);
      }
    }

    const candidateDisplay = candidates
      .map((candidate) => {
        const profile = charProfileMap.get(candidate.characterId.toString());
        return {
          id: candidate._id.toString(),
          characterId: candidate.characterId.toString(),
          sequentialId: profile?.sequentialId,
          characterName: candidate.characterName,
          avatarUrl: profile?.avatarUrl ?? null,
          borderKey: profile?.borderKey ?? null,
          tintColor: profile?.tintColor ?? null,
          voteCount: voteCountMap.get(candidate.characterId.toString()) ?? 0,
          isCurrentCommittee: committeeIds.some((id) => id.equals(candidate.characterId)),
        };
      })
      .sort((left, right) => right.voteCount - left.voteCount || left.id.localeCompare(right.id));

    electionDisplay = {
      id: election._id.toString(),
      status: election.status,
      startTime: election.startTime.toISOString(),
      endTime: election.endTime.toISOString(),
      startTurn: election.startTurn,
      endTurn: election.endTurn,
      durationTurns: election.durationTurns,
      candidates: candidateDisplay,
      totalVoters: votes.length,
      winnerIds: election.winnerIds.map((id) => id.toString()),
    };

    if (authUser?.character && election.status === "voting") {
      const userVote = await nationalCommitteeVotesCollection(db).findOne({
        electionId: election._id,
        voterId: authUser.character._id,
      });
      if (userVote) {
        userVotes = userVote.candidateIds
          .map((candidateId) => candidateId.toString())
          .filter((candidateId) => activeCandidateIds.has(candidateId));
      }
      isCandidate = candidates.some((candidate) =>
        candidate.characterId.equals(authUser.character!._id)
      );
    }
  }

  return {
    committeeMembers,
    committeeSize: COMMITTEE_SIZE,
    election: electionDisplay,
    // The vote route refuses during the new-character cooldown, like the enter route.
    canVote: !!isMember && runCooldownUntil === null,
    canRun: !!isMember,
    runCooldownUntil,
    userVotes,
    isCandidate,
    electionDuration: COMMITTEE_ELECTION_DURATION_TURNS,
  };
}
