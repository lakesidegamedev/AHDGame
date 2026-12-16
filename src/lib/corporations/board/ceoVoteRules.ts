/**
 * Tape and tally rules for board director CEO appointment votes.
 * Pure data in, plain data out.
 */

export interface CeoBallot {
  voterKey: string;
  voterIsCorporation: boolean;
  candidateId: string;
  timestamp: number;
  tieId: string;
}

export function dedupeCeoBallots(ballots: ReadonlyArray<CeoBallot>): CeoBallot[] {
  const latestByVoter = new Map<string, CeoBallot>();
  for (const ballot of ballots) {
    const existing = latestByVoter.get(ballot.voterKey);
    if (!existing) {
      latestByVoter.set(ballot.voterKey, ballot);
      continue;
    }
    if (
      ballot.timestamp > existing.timestamp ||
      (ballot.timestamp === existing.timestamp && ballot.tieId > existing.tieId)
    ) {
      latestByVoter.set(ballot.voterKey, ballot);
    }
  }
  return [...latestByVoter.values()];
}

export function tallyDirectorCeoBallots(
  ballots: ReadonlyArray<CeoBallot>,
  directorIds: ReadonlySet<string>
): { counts: Map<string, number>; totalVotes: number } {
  const counts = new Map<string, number>();
  let totalVotes = 0;
  for (const ballot of ballots) {
    if (ballot.voterIsCorporation) continue;
    if (!directorIds.has(ballot.voterKey)) continue;
    counts.set(ballot.candidateId, (counts.get(ballot.candidateId) ?? 0) + 1);
    totalVotes++;
  }
  return { counts, totalVotes };
}

export function majorityCeoCandidate(
  counts: ReadonlyMap<string, number>,
  directorCount: number
): string | null {
  if (directorCount <= 0) return null;
  for (const [candidateId, count] of counts) {
    if (count * 2 > directorCount) return candidateId;
  }
  return null;
}
