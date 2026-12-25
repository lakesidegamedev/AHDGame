/**
 * Pure rules for union candidate endorsement betrayal detection and backlash.
 *
 * When a bill with a recorded union stance ("endorse" | "oppose") is enacted,
 * an endorsed legislator who voted opposite the union's position triggers
 * endorsement withdrawal, bounded working-class approval backlash, and union
 * member anger.
 */

import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

export type UnionBillStance = "endorse" | "oppose";
export type BillVoteChoice = "for" | "against" | "abstain";
export type BetrayalReason = "voted_against_endorsed_bill" | "voted_for_opposed_bill";

export const ENDORSEMENT_BETRAYAL_MIN_LEGISLATOR_PENALTY = 1.5;
export const ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY = 6;
export const ENDORSEMENT_BETRAYAL_MIN_UNION_PENALTY = 1;
export const ENDORSEMENT_BETRAYAL_MAX_UNION_PENALTY = 4;

export interface BillVoteMaps {
  votes?: Record<string, BillVoteChoice>;
  otherChamberVotes?: Record<string, BillVoteChoice>;
  vetoOverrideVotes?: Record<string, BillVoteChoice>;
  overrideVotes?: Record<string, BillVoteChoice>;
}

export interface EndorsementBetrayalInput {
  /** Union's recorded stance on the enacted bill. */
  stance: UnionBillStance;
  /** Legislator's final vote on the bill. */
  vote: BillVoteChoice | undefined;
  /** Union membership strength (0..100). */
  membershipStrength?: number;
  /** Existing endorsement status; absent reads as "active". */
  endorsementStatus?: "active" | "withdrawn";
}

export interface EndorsementBetrayalResult {
  isBetrayal: boolean;
  reason: BetrayalReason | null;
  /** Positive magnitude subtracted from the legislator's working-class buckets. */
  legislatorApprovalPenalty: number;
  /** Positive magnitude representing the union's embarrassment/approval cost. */
  unionApprovalPenalty: number;
  /** Bounded rank-and-file anger score (0..100). */
  unionAnger: number;
}

const NO_BETRAYAL: EndorsementBetrayalResult = {
  isBetrayal: false,
  reason: null,
  legislatorApprovalPenalty: 0,
  unionApprovalPenalty: 0,
  unionAnger: 0,
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeVoterKey(rawKey: string): string {
  return rawKey.startsWith("npp_") ? rawKey.slice(4) : rawKey;
}

/**
 * Resolve each legislator's final vote across origin chamber, second chamber,
 * and veto-override ballots. Later ballots supersede earlier ones, and `npp_`
 * prefixes are normalized away so keys match character/NPP ObjectId strings.
 */
export function buildFinalBillVoteMap(ballots: BillVoteMaps): Map<string, BillVoteChoice> {
  const finalVoteById = new Map<string, BillVoteChoice>();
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
      const voterId = normalizeVoterKey(rawId);
      if (voterId.length === 0) continue;
      finalVoteById.set(voterId, vote);
    }
  }
  return finalVoteById;
}

/**
 * Determine whether an endorsed legislator betrayed a union's recorded bill
 * stance on an enacted bill, and compute bounded backlash metrics.
 */
export function evaluateEndorsementBetrayal(
  input: EndorsementBetrayalInput
): EndorsementBetrayalResult {
  if (input.endorsementStatus === "withdrawn") return NO_BETRAYAL;
  if (input.vote !== "for" && input.vote !== "against") return NO_BETRAYAL;

  let reason: BetrayalReason | null = null;
  if (input.stance === "endorse" && input.vote === "against") {
    reason = "voted_against_endorsed_bill";
  } else if (input.stance === "oppose" && input.vote === "for") {
    reason = "voted_for_opposed_bill";
  }
  if (!reason) return NO_BETRAYAL;

  const strength = clamp(input.membershipStrength ?? 50, 0, 100);
  const strengthRatio = strength / 100;
  const legislatorApprovalPenalty = roundTo2(
    clamp(
      ENDORSEMENT_BETRAYAL_MIN_LEGISLATOR_PENALTY +
        strengthRatio *
          (ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY -
            ENDORSEMENT_BETRAYAL_MIN_LEGISLATOR_PENALTY),
      ENDORSEMENT_BETRAYAL_MIN_LEGISLATOR_PENALTY,
      ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY
    )
  );
  const unionApprovalPenalty = roundTo2(
    clamp(
      ENDORSEMENT_BETRAYAL_MIN_UNION_PENALTY +
        strengthRatio *
          (ENDORSEMENT_BETRAYAL_MAX_UNION_PENALTY - ENDORSEMENT_BETRAYAL_MIN_UNION_PENALTY),
      ENDORSEMENT_BETRAYAL_MIN_UNION_PENALTY,
      ENDORSEMENT_BETRAYAL_MAX_UNION_PENALTY
    )
  );
  const unionAnger = Math.round(clamp(35 + strengthRatio * 55, 0, 100));

  return {
    isBetrayal: true,
    reason,
    legislatorApprovalPenalty,
    unionApprovalPenalty,
    unionAnger,
  };
}

/**
 * Convert a positive betrayal penalty magnitude into signed negative
 * demographic-bucket approval deltas matching each country's bucket keys.
 */
export function betrayalBucketImpacts(
  penalty: number,
  countryId?: string
): Record<string, number> {
  if (!Number.isFinite(penalty) || penalty <= 0) return {};
  const primary = -roundTo2(Math.min(ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY, penalty));
  const secondary = -roundTo2(Math.abs(primary) * 0.7);
  if (countryHasFeature("usLib", countryId)) {
    return {
      "wealth:low": primary,
      "education:no_college": secondary,
    };
  }
  if (countryHasFeature("ukLib", countryId)) {
    return {
      "income:low": primary,
      "education:no_qualifications": secondary,
    };
  }
  return {
    "income:low": primary,
  };
}
