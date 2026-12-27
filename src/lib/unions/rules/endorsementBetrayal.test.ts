import { describe, expect, it } from "vitest";
import {
  ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY,
  ENDORSEMENT_BETRAYAL_MAX_UNION_PENALTY,
  ENDORSEMENT_BETRAYAL_MIN_LEGISLATOR_PENALTY,
  ENDORSEMENT_BETRAYAL_MIN_UNION_PENALTY,
  betrayalBucketImpacts,
  buildFinalBillVoteMap,
  evaluateEndorsementBetrayal,
} from "./endorsementBetrayal";

describe("endorsementBetrayal rules", () => {
  it("flags voting against an endorsed bill as a betrayal with bounded penalties", () => {
    const result = evaluateEndorsementBetrayal({
      stance: "endorse",
      vote: "against",
      membershipStrength: 80,
    });
    expect(result.isBetrayal).toBe(true);
    expect(result.reason).toBe("voted_against_endorsed_bill");
    expect(result.legislatorApprovalPenalty).toBeGreaterThanOrEqual(
      ENDORSEMENT_BETRAYAL_MIN_LEGISLATOR_PENALTY
    );
    expect(result.legislatorApprovalPenalty).toBeLessThanOrEqual(
      ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY
    );
    expect(result.unionApprovalPenalty).toBeGreaterThanOrEqual(
      ENDORSEMENT_BETRAYAL_MIN_UNION_PENALTY
    );
    expect(result.unionApprovalPenalty).toBeLessThanOrEqual(ENDORSEMENT_BETRAYAL_MAX_UNION_PENALTY);
    expect(result.unionAnger).toBeGreaterThan(0);
    expect(result.unionAnger).toBeLessThanOrEqual(100);
  });

  it("flags voting for an opposed bill as a betrayal", () => {
    const result = evaluateEndorsementBetrayal({
      stance: "oppose",
      vote: "for",
      membershipStrength: 60,
    });
    expect(result.isBetrayal).toBe(true);
    expect(result.reason).toBe("voted_for_opposed_bill");
  });

  it("does not flag aligned votes, abstentions, missing votes, or already-withdrawn endorsements", () => {
    expect(
      evaluateEndorsementBetrayal({ stance: "endorse", vote: "for", membershipStrength: 90 })
        .isBetrayal
    ).toBe(false);
    expect(
      evaluateEndorsementBetrayal({ stance: "oppose", vote: "against", membershipStrength: 90 })
        .isBetrayal
    ).toBe(false);
    expect(
      evaluateEndorsementBetrayal({ stance: "endorse", vote: "abstain", membershipStrength: 90 })
        .isBetrayal
    ).toBe(false);
    expect(
      evaluateEndorsementBetrayal({ stance: "endorse", vote: undefined, membershipStrength: 90 })
        .isBetrayal
    ).toBe(false);
    expect(
      evaluateEndorsementBetrayal({
        stance: "endorse",
        vote: "against",
        membershipStrength: 90,
        endorsementStatus: "withdrawn",
      }).isBetrayal
    ).toBe(false);
  });

  it("scales penalties monotonically with membership strength and clamps out-of-range inputs", () => {
    const weak = evaluateEndorsementBetrayal({
      stance: "endorse",
      vote: "against",
      membershipStrength: 0,
    });
    const strong = evaluateEndorsementBetrayal({
      stance: "endorse",
      vote: "against",
      membershipStrength: 100,
    });
    const huge = evaluateEndorsementBetrayal({
      stance: "endorse",
      vote: "against",
      membershipStrength: 500,
    });
    expect(weak.legislatorApprovalPenalty).toBe(ENDORSEMENT_BETRAYAL_MIN_LEGISLATOR_PENALTY);
    expect(strong.legislatorApprovalPenalty).toBe(ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY);
    expect(huge.legislatorApprovalPenalty).toBe(ENDORSEMENT_BETRAYAL_MAX_LEGISLATOR_PENALTY);
    expect(strong.unionAnger).toBeGreaterThan(weak.unionAnger);
  });

  it("builds final vote map with npp_ prefix stripping and later-ballot precedence", () => {
    const votes = buildFinalBillVoteMap({
      votes: {
        char1: "for",
        npp_abc123: "against",
      },
      otherChamberVotes: {
        char1: "against",
      },
      vetoOverrideVotes: {
        npp_abc123: "for",
      },
    });
    expect(votes.get("char1")).toBe("against");
    expect(votes.get("abc123")).toBe("for");
  });

  it("maps penalties to country-specific working-class approval buckets", () => {
    expect(betrayalBucketImpacts(4, "US")).toEqual({
      "wealth:low": -4,
      "education:no_college": -2.8,
    });
    expect(betrayalBucketImpacts(4, "UK")).toEqual({
      "income:low": -4,
      "education:no_qualifications": -2.8,
    });
    expect(betrayalBucketImpacts(4, "CA")).toEqual({
      "income:low": -4,
    });
    expect(betrayalBucketImpacts(0, "US")).toEqual({});
  });
});
