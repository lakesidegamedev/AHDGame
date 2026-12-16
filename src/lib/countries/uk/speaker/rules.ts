export interface CommonsSpeakerMember {
  id: string;
  party: string;
  seats: number;
  isNpp: boolean;
}

export interface CommonsSpeakerNomination {
  memberId: string;
  nominatedOnTurn: number;
}

export interface CommonsSpeakerElection {
  nominationEndsOnTurn: number;
  votingEndsOnTurn: number;
  nominations: CommonsSpeakerNomination[];
  ballots: Record<string, string>;
}

export interface CommonsSpeakerState {
  parliament: string;
  revision: number;
  election?: CommonsSpeakerElection;
  holder?: { memberId: string; electedOnTurn: number };
  lastResult?: CommonsSpeakerCandidateResult[];
}

export function newCommonsSpeakerElection(turn: number): CommonsSpeakerElection {
  return {
    nominationEndsOnTurn: turn + 12,
    votingEndsOnTurn: turn + 24,
    nominations: [],
    ballots: {},
  };
}

export function commonsSpeakerNominations(
  members: readonly CommonsSpeakerMember[],
  executiveMembers: ReadonlySet<string>,
  nominations: readonly CommonsSpeakerNomination[],
  nominationEndsOnTurn: number
): CommonsSpeakerNomination[] {
  const eligible = eligibleCommonsSpeakerMembers(members, executiveMembers);
  const memberById = new Map(eligible.map((member) => [member.id, member]));
  const current = nominations.filter((entry) => memberById.has(entry.memberId));
  const partiesWithNominees = new Set(
    current.map((entry) => memberById.get(entry.memberId)?.party)
  );
  const nonPlayers = eligible
    .filter((member) => member.isNpp && member.party)
    .sort((a, b) => b.seats - a.seats || a.id.localeCompare(b.id));
  for (const member of nonPlayers) {
    if (partiesWithNominees.has(member.party)) continue;
    partiesWithNominees.add(member.party);
    current.push({ memberId: member.id, nominatedOnTurn: nominationEndsOnTurn });
  }
  return current;
}

export interface CommonsSpeakerCandidateResult {
  memberId: string;
  playerVotes: number;
  nonPlayerVotes: number;
  totalVotes: number;
}

export function eligibleCommonsSpeakerMembers(
  members: readonly CommonsSpeakerMember[],
  executiveMembers: ReadonlySet<string>
): CommonsSpeakerMember[] {
  return members.filter((member) => member.seats > 0 && !executiveMembers.has(member.id));
}

export function countCommonsSpeakerElection(
  members: readonly CommonsSpeakerMember[],
  executiveMembers: ReadonlySet<string>,
  nominations: readonly CommonsSpeakerNomination[],
  ballots: Readonly<Record<string, string>>
) {
  const eligible = eligibleCommonsSpeakerMembers(members, executiveMembers);
  const memberById = new Map(eligible.map((member) => [member.id, member]));
  const results = new Map<string, CommonsSpeakerCandidateResult>();
  const earliestByParty = new Map<string, string>();
  const nominationsInOrder = [...nominations].sort(
    (a, b) => a.nominatedOnTurn - b.nominatedOnTurn || a.memberId.localeCompare(b.memberId)
  );
  for (const nomination of nominationsInOrder) {
    const member = memberById.get(nomination.memberId);
    if (!member || results.has(member.id)) continue;
    results.set(member.id, {
      memberId: member.id,
      playerVotes: 0,
      nonPlayerVotes: 0,
      totalVotes: 0,
    });
    if (member.party && !earliestByParty.has(member.party))
      earliestByParty.set(member.party, member.id);
  }
  for (const member of members) {
    const target = member.isNpp ? earliestByParty.get(member.party) : ballots[member.id];
    const candidate = target ? results.get(target) : undefined;
    if (!candidate || member.seats <= 0) continue;
    if (member.isNpp) candidate.nonPlayerVotes += member.seats;
    else candidate.playerVotes += member.seats;
    candidate.totalVotes += member.seats;
  }
  const ranked = [...results.values()].sort((a, b) => b.totalVotes - a.totalVotes);
  const winner = ranked[0];
  return { ranked, winnerId: winner && winner.totalVotes > 0 ? winner.memberId : null };
}
