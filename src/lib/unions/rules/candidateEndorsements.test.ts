import { describe, it, expect } from "vitest";
import {
  UNION_ENDORSEMENT_APPROVAL_SCALE_MAX,
  UNION_ENDORSEMENT_APPROVAL_SCALE_MIN,
  UNION_ENDORSEMENT_MAX_MULTIPLIER,
  UNION_ENDORSEMENT_MIN_MULTIPLIER,
  computeUnionEndorsementUnitMultiplier,
  computeUnionMembershipStrength,
  scoreUnionCandidateEndorsement,
  unionApprovalMobilizationMultiplier,
} from "./candidateEndorsements";

describe("union candidate endorsement rules", () => {
  it("boosts working-class support proportionally to union strength for aligned pro-labour candidates", () => {
    const strong = scoreUnionCandidateEndorsement({
      membershipStrength: 85,
      unionApproval: 70,
      candidateEconomicPosition: -6,
    });
    const weak = scoreUnionCandidateEndorsement({
      membershipStrength: 20,
      unionApproval: 50,
      candidateEconomicPosition: -6,
    });

    expect(strong.isBackfire).toBe(false);
    expect(strong.effectDelta).toBeGreaterThan(weak.effectDelta);
    expect(strong.unionApprovalPenalty).toBe(0);
    expect(strong.label).toBe("Aligned boost");
  });

  it("applies an ideological mismatch backfire penalty for strongly anti-labour candidates", () => {
    const backfire = scoreUnionCandidateEndorsement({
      membershipStrength: 80,
      unionApproval: 65,
      candidateEconomicPosition: 7,
    });

    expect(backfire.isBackfire).toBe(true);
    expect(backfire.effectDelta).toBeLessThan(0);
    expect(backfire.unionApprovalPenalty).toBeGreaterThanOrEqual(2);
    expect(backfire.label).toBe("Ideological backfire");
  });

  it("weights working-class census buckets higher than non-working-class buckets and clamps stacked endorsements", () => {
    const aligned = [{ effectDelta: 0.06 }];
    const wcMult = computeUnionEndorsementUnitMultiplier(
      aligned,
      "wealth:low|education:no_college"
    );
    const nonWcMult = computeUnionEndorsementUnitMultiplier(
      aligned,
      "wealth:high|education:college"
    );
    expect(wcMult).toBeCloseTo(1.06, 4);
    expect(nonWcMult).toBeCloseTo(1.021, 4);

    // Stacking many endorsements stays cleanly bounded
    const hugeStack = Array.from({ length: 10 }, () => ({ effectDelta: 0.09 }));
    expect(computeUnionEndorsementUnitMultiplier(hugeStack, "wealth:low")).toBe(
      UNION_ENDORSEMENT_MAX_MULTIPLIER
    );
    const hugeBackfire = Array.from({ length: 10 }, () => ({ effectDelta: -0.07 }));
    expect(computeUnionEndorsementUnitMultiplier(hugeBackfire, "wealth:low")).toBe(
      UNION_ENDORSEMENT_MIN_MULTIPLIER
    );
  });

  it("derives membership strength monotonically from workers, density, and banked strength", () => {
    const low = computeUnionMembershipStrength({
      totalWorkers: 1000,
      avgUnionization: 20,
      unionStrength: 10,
    });
    const high = computeUnionMembershipStrength({
      totalWorkers: 25_000,
      avgUnionization: 75,
      unionStrength: 200,
    });
    expect(high).toBeGreaterThan(low);
    expect(high).toBeLessThanOrEqual(100);
  });

  it("scales endorsement mobilization with union approval within [0.85, 1.15] and defaults to 1.0", () => {
    expect(unionApprovalMobilizationMultiplier(undefined)).toBe(1);
    expect(unionApprovalMobilizationMultiplier(Number.NaN)).toBe(1);
    expect(unionApprovalMobilizationMultiplier(50)).toBeCloseTo(1, 6);
    expect(unionApprovalMobilizationMultiplier(0)).toBe(UNION_ENDORSEMENT_APPROVAL_SCALE_MIN);
    expect(unionApprovalMobilizationMultiplier(100)).toBe(UNION_ENDORSEMENT_APPROVAL_SCALE_MAX);
    expect(unionApprovalMobilizationMultiplier(75)).toBeCloseTo(1.075, 6);
    expect(unionApprovalMobilizationMultiplier(25)).toBeCloseTo(0.925, 6);
  });
});
