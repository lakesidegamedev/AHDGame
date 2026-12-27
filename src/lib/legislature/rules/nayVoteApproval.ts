/**
 * Pure rules for symmetric "Nay" vote voter-group approval accountability on
 * enacted legislation.
 *
 * When a bill passes into law:
 * - "Aye" ("for") voters receive 100% of the bill's demographic bucket impacts.
 * - "Nay" ("against") voters receive the inverted bucket impacts at 50% weight
 *   (opposing a bill popular with a group costs approval with that group;
 *   opposing an unpopular bill earns approval with that group).
 * - Abstentions receive 0.
 */

export const NAY_VOTE_APPROVAL_WEIGHT = 0.5;

export type EnactedVoteChoice = "for" | "against" | "abstain";

export interface EnactedBillBallots {
  votes?: Record<string, EnactedVoteChoice>;
  otherChamberVotes?: Record<string, EnactedVoteChoice>;
  vetoOverrideVotes?: Record<string, EnactedVoteChoice>;
  overrideVotes?: Record<string, EnactedVoteChoice>;
}

/**
 * Invert and scale demographic bucket approval impacts for legislators who
 * voted "Nay" on a bill that still passed.
 */
export function invertImpactsForNay(
  impacts: Readonly<Record<string, number>>,
  weight: number = NAY_VOTE_APPROVAL_WEIGHT
): Record<string, number> {
  if (!Number.isFinite(weight) || weight <= 0) return {};
  const inverted: Record<string, number> = {};
  for (const [bucket, value] of Object.entries(impacts)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value === 0) continue;
    const scaled = Math.round(-value * weight * 100) / 100;
    if (scaled !== 0) {
      inverted[bucket] = scaled;
    }
  }
  return inverted;
}

function normalizeVoterId(rawKey: string): string {
  return rawKey.startsWith("npp_") ? rawKey.slice(4) : rawKey;
}

/**
 * Partition voters on an enacted bill into final "for" and "against" lists
 * across origin chamber, second chamber, and veto-override ballots.
 *
 * Later ballots supersede earlier ones for the same legislator ID, and
 * abstentions produce neither a "for" nor an "against" entry.
 */
export function partitionEnactedBillVoters(ballots: EnactedBillBallots): {
  forVoters: string[];
  againstVoters: string[];
} {
  const finalVoteById = new Map<string, EnactedVoteChoice>();
  const orderedMaps = [
    ballots.votes,
    ballots.otherChamberVotes,
    ballots.vetoOverrideVotes,
    ballots.overrideVotes,
  ];
  for (const map of orderedMaps) {
    if (!map) continue;
    for (const [rawId, vote] of Object.entries(map)) {
      if (vote !== "for" && vote !== "against" && vote !== "abstain") continue;
      const voterId = normalizeVoterId(rawId);
      if (voterId.length === 0) continue;
      finalVoteById.set(voterId, vote);
    }
  }

  const forVoters: string[] = [];
  const againstVoters: string[] = [];
  for (const [voterId, vote] of finalVoteById.entries()) {
    if (vote === "for") {
      forVoters.push(voterId);
    } else if (vote === "against") {
      againstVoters.push(voterId);
    }
  }
  return { forVoters, againstVoters };
}
