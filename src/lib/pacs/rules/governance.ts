import type { ContributionWeight } from "./contributions";

export interface HeadVoteInput {
  voterKind: "character" | "corporation";
  voterId: string;
  candidateCharacterId: string;
}

export function headVoteTally(
  votes: readonly HeadVoteInput[],
  contributions: readonly ContributionWeight[],
  eligibleCandidates: ReadonlySet<string>
): Map<string, number> {
  const weights = new Map<string, number>();
  for (const entry of contributions) {
    if (!Number.isFinite(entry.totalContributed) || entry.totalContributed <= 0) continue;
    weights.set(`${entry.contributorKind}:${entry.contributorId}`, entry.totalContributed);
  }
  const tally = new Map<string, number>();
  for (const vote of votes) {
    if (!eligibleCandidates.has(vote.candidateCharacterId)) continue;
    const weight = weights.get(`${vote.voterKind}:${vote.voterId}`) ?? 0;
    if (weight <= 0) continue;
    tally.set(vote.candidateCharacterId, (tally.get(vote.candidateCharacterId) ?? 0) + weight);
  }
  return tally;
}

export function totalVotingPower(contributions: readonly ContributionWeight[]): number {
  return contributions.reduce(
    (sum, entry) =>
      Number.isFinite(entry.totalContributed) && entry.totalContributed > 0
        ? sum + entry.totalContributed
        : sum,
    0
  );
}

export function winningHeadCandidate(
  tally: ReadonlyMap<string, number>,
  totalPower: number,
  threshold: number
): string | null {
  if (!Number.isFinite(totalPower) || totalPower <= 0) return null;
  const winner = [...tally.entries()].sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  )[0];
  if (!winner) return null;
  return winner[1] > totalPower * threshold ? winner[0] : null;
}
