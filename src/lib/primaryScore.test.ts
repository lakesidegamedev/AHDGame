/**
 * Pure function tests for primary score calculations.
 * No DB mocking needed — tests determinism, edge cases, and scoring ranges.
 */
import { describe, it, expect } from "vitest";
import {
  calcPrimaryScore,
  calcPresidentPrimaryScore,
  primarySharePctSoftmax,
  effectivePartyInfluenceForPresidentialPrimary,
  PRESIDENT_PRIMARY_PARTY_INFLUENCE_WEIGHT,
  buildPartyChairMaps,
  resolvePartyChairPrimaryRole,
  buildPartyChairIdSet,
  scorePrimaryCandidate,
  describeRegionalPrimaryScore,
} from "./primaryScore";

describe("calcPrimaryScore", () => {
  it("returns maximum score for perfect alignment, high favorability, high influence", () => {
    // Perfect party alignment (0 diff), 100% favorability, capped influence
    const score = calcPrimaryScore(5, 5, 5, 5, 100, 1000);
    expect(score).toBeGreaterThan(0);
    // calcPrimaryScore caps PI at 100 internally; max raw = 40 + 35 + 25 = 100
    expect(score).toBeGreaterThan(90);
  });

  it("returns zero or near-zero for worst case", () => {
    // Max policy distance, 0 favorability, 0 influence
    const score = calcPrimaryScore(-10, -10, 10, 10, 0, 0);
    // alignment = max(0, 40 - 40*2) = 0, fav = 0, inf = 0
    expect(score).toBe(0);
  });

  it("is deterministic — same inputs always produce same output", () => {
    const args = [3, -2, 5, 1, 65, 200] as const;
    const results = Array.from({ length: 20 }, () => calcPrimaryScore(...args));
    expect(new Set(results).size).toBe(1);
  });

  it("higher favorability increases score", () => {
    const low = calcPrimaryScore(0, 0, 0, 0, 30, 50);
    const high = calcPrimaryScore(0, 0, 0, 0, 80, 50);
    expect(high).toBeGreaterThan(low);
  });

  it("higher political influence increases score", () => {
    const low = calcPrimaryScore(0, 0, 0, 0, 50, 10);
    const high = calcPrimaryScore(0, 0, 0, 0, 50, 500);
    expect(high).toBeGreaterThan(low);
  });

  it("caps state-race influence at 100 for scoring", () => {
    const atCap = calcPrimaryScore(0, 0, 0, 0, 50, 100);
    const aboveCap = calcPrimaryScore(0, 0, 0, 0, 50, 500);
    expect(aboveCap).toBe(atCap);
  });

  it("caps favorability at 100 for scoring", () => {
    const atCap = calcPrimaryScore(0, 0, 0, 0, 100, 50);
    const aboveCap = calcPrimaryScore(0, 0, 0, 0, 140, 50);
    expect(aboveCap).toBe(atCap);
  });

  it("worse party alignment decreases score", () => {
    const aligned = calcPrimaryScore(5, 5, 5, 5, 50, 100);
    const misaligned = calcPrimaryScore(-5, -5, 5, 5, 50, 100);
    expect(aligned).toBeGreaterThan(misaligned);
  });

  it("uses split alignment when state lean is provided", () => {
    // Candidate (1, 1.75) vs Party (2, 2) vs State (1, 1)
    // With state: align_state(25) closer + align_party(15) → higher than party-only baseline
    const withState = calcPrimaryScore(1, 1.75, 2, 2, 50, 50, 0, 1, 1);
    const withoutState = calcPrimaryScore(1, 1.75, 2, 2, 50, 50);
    expect(withState).toBeGreaterThan(withoutState);
  });

  it("falls back to 40-pt party alignment when state lean is null/undefined (one or both)", () => {
    const noState = calcPrimaryScore(1, 1.75, 2, 2, 50, 50);
    const onlyEcon = calcPrimaryScore(1, 1.75, 2, 2, 50, 50, 0, 1, null);
    const onlySocial = calcPrimaryScore(1, 1.75, 2, 2, 50, 50, 0, null, 1);
    const onlyEconUndef = calcPrimaryScore(1, 1.75, 2, 2, 50, 50, 0, 1, undefined);
    const onlySocialUndef = calcPrimaryScore(1, 1.75, 2, 2, 50, 50, 0, undefined, 1);
    expect(onlyEcon).toBe(noState);
    expect(onlySocial).toBe(noState);
    expect(onlyEconUndef).toBe(noState);
    expect(onlySocialUndef).toBe(noState);
  });

  it("infamy reduces score by ~5% at infamy=100", () => {
    const clean = calcPrimaryScore(0, 0, 0, 0, 100, 100, 0);
    const infamous = calcPrimaryScore(0, 0, 0, 0, 100, 100, 100);
    expect(infamous / clean).toBeCloseTo(0.95, 4);
  });

  it("infamy=0 (or undefined) leaves score unchanged", () => {
    const undef = calcPrimaryScore(0, 0, 0, 0, 100, 100);
    const zero = calcPrimaryScore(0, 0, 0, 0, 100, 100, 0);
    expect(zero).toBe(undef);
  });

  it("state alignment dominates party alignment (Hiven/Noem real-world case)", () => {
    // Texas leans roughly +1 econ, +0.5 social
    // GOP party position: +2 / +2
    // Hiven (1, 1.75): farther from TX than Noem (1, 1.0)
    // With state weighting at 25/15 + Noem's higher fav and PI, Noem should win
    const stateEcon = 1;
    const stateSocial = 0.5;
    const hiven = calcPrimaryScore(1, 1.75, 2, 2, 97.7, 84.2, 12.6, stateEcon, stateSocial);
    const noem = calcPrimaryScore(1, 1.0, 2, 2, 98.0, 92.1, 0.0, stateEcon, stateSocial);
    expect(noem).toBeGreaterThan(hiven);
  });
});

describe("scorePrimaryCandidate", () => {
  it("matches the state formula and applies the shared NPP penalty once", () => {
    const base = calcPrimaryScore(1, -1, 2, -2, 70, 45, 10, 0, 0);
    const player = scorePrimaryCandidate({
      isPresidential: false,
      isNPP: false,
      hasPlayerInParty: true,
      candidateEcon: 1,
      candidateSocial: -1,
      partyEcon: 2,
      partySocial: -2,
      favorability: 70,
      politicalInfluence: 45,
      infamy: 10,
      stateEconLean: 0,
      stateSocialLean: 0,
    });
    const npp = scorePrimaryCandidate({
      isPresidential: false,
      isNPP: true,
      hasPlayerInParty: true,
      candidateEcon: 1,
      candidateSocial: -1,
      partyEcon: 2,
      partySocial: -2,
      favorability: 70,
      politicalInfluence: 45,
      infamy: 10,
      stateEconLean: 0,
      stateSocialLean: 0,
    });
    expect(player).toBe(base);
    expect(npp).toBeLessThan(base);
  });

  it("matches the presidential formula with national and party influence", () => {
    const expected = calcPresidentPrimaryScore(1, -1, 2, -2, 70, 80, 60, 10);
    expect(
      scorePrimaryCandidate({
        isPresidential: true,
        isNPP: false,
        hasPlayerInParty: true,
        candidateEcon: 1,
        candidateSocial: -1,
        partyEcon: 2,
        partySocial: -2,
        favorability: 70,
        politicalInfluence: 45,
        nationalInfluence: 80,
        partyInfluence: 60,
        infamy: 10,
      })
    ).toBe(expected);
  });
});

describe("calcPresidentPrimaryScore", () => {
  it("returns maximum score for perfect inputs", () => {
    // 7th arg is partyInfluence (~0-150 scale); 150 maxes the party-clout lever.
    const score = calcPresidentPrimaryScore(5, 5, 5, 5, 100, 1000, 150);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeGreaterThan(90);
  });

  it("returns zero or near-zero for worst case", () => {
    const score = calcPresidentPrimaryScore(-10, -10, 10, 10, 0, 0, 0);
    expect(score).toBe(0);
  });

  it("is deterministic", () => {
    const args = [3, -2, 5, 1, 65, 200, 50] as const;
    const results = Array.from({ length: 20 }, () => calcPresidentPrimaryScore(...args));
    expect(new Set(results).size).toBe(1);
  });

  it("higher party influence increases score", () => {
    const low = calcPresidentPrimaryScore(0, 0, 0, 0, 50, 100, 10);
    const high = calcPresidentPrimaryScore(0, 0, 0, 0, 50, 100, 90);
    expect(high).toBeGreaterThan(low);
  });

  it("party influence is linear and uncapped (no ceiling at 150)", () => {
    // At/below the reference scale the lever is linear as before...
    const below = calcPresidentPrimaryScore(0, 0, 0, 0, 50, 100, 100);
    const atScale = calcPresidentPrimaryScore(0, 0, 0, 0, 50, 100, 150);
    expect(atScale).toBeGreaterThan(below);
    // ...and it KEEPS paying off above the reference scale rather than pinning.
    // partyInfluence 300 = 2× the scale, so the gain over `atScale` is exactly
    // one more WEIGHT's worth: (300-150)/150 × WEIGHT. Asserted against the
    // constant rather than a literal so a weight rebalance doesn't masquerade as
    // a regression in the uncapped-linearity property this test actually guards.
    const overScale = calcPresidentPrimaryScore(0, 0, 0, 0, 50, 100, 300);
    expect(overScale).toBeGreaterThan(atScale);
    expect(overScale - atScale).toBeCloseTo(PRESIDENT_PRIMARY_PARTY_INFLUENCE_WEIGHT, 5);
  });

  it("caps presidential favorability at 100 for scoring", () => {
    const atCap = calcPresidentPrimaryScore(0, 0, 0, 0, 100, 100, 50);
    const aboveCap = calcPresidentPrimaryScore(0, 0, 0, 0, 125, 100, 50);
    expect(aboveCap).toBe(atCap);
  });

  it("weights party influence more than national reach", () => {
    const base = calcPresidentPrimaryScore(0, 0, 0, 0, 0, 0, 0);
    const withPartyInfluence = calcPresidentPrimaryScore(0, 0, 0, 0, 0, 0, 150);
    const withReach = calcPresidentPrimaryScore(0, 0, 0, 0, 0, 600, 0);
    // Party influence weight (30) > national reach weight (20)
    expect(withPartyInfluence - base).toBeGreaterThan(withReach - base);
  });

  it("effectivePartyInfluenceForPresidentialPrimary: chairs get no inherent boost (reverted)", () => {
    // Chair role no longer amplifies party influence in presidential primaries.
    // The raw value passes through unchanged for every role and geography.
    expect(effectivePartyInfluenceForPresidentialPrimary(100, null)).toBe(100);
    expect(effectivePartyInfluenceForPresidentialPrimary(100, "national")).toBe(100);
    expect(effectivePartyInfluenceForPresidentialPrimary(100, "state")).toBe(100);
    // In chair state — still no boost
    expect(
      effectivePartyInfluenceForPresidentialPrimary(100, "state", {
        currentStateId: "PA",
        chairStateIds: ["PA"],
        countryId: "US",
      })
    ).toBe(100);
    // Adjacent (PA↔NJ) — still no boost
    expect(
      effectivePartyInfluenceForPresidentialPrimary(100, "state", {
        currentStateId: "NJ",
        chairStateIds: ["PA"],
        countryId: "US",
      })
    ).toBe(100);
    // Negative clamps to 0
    expect(effectivePartyInfluenceForPresidentialPrimary(-5, "national")).toBe(0);
  });

  it("chair role does not change presidential primary score (boost removed)", () => {
    const raw = 100;
    const without = calcPresidentPrimaryScore(
      0,
      0,
      0,
      0,
      50,
      100,
      effectivePartyInfluenceForPresidentialPrimary(raw, null)
    );
    const withChair = calcPresidentPrimaryScore(
      0,
      0,
      0,
      0,
      50,
      100,
      effectivePartyInfluenceForPresidentialPrimary(raw, "national")
    );
    expect(withChair).toBe(without);
  });

  it("buildPartyChairMaps separates national and state chairs", () => {
    const national = { toString: () => "national-chair" };
    const state = { toString: () => "state-chair" };
    const maps = buildPartyChairMaps([{ chairId: national }], [{ chairId: state, stateId: "PA" }]);
    expect(maps.nationalChairIds.has("national-chair")).toBe(true);
    expect(maps.stateChairStatesByCharacterId.get("state-chair")).toEqual(["PA"]);
    expect(resolvePartyChairPrimaryRole("national-chair", maps)).toBe("national");
    expect(resolvePartyChairPrimaryRole("state-chair", maps)).toBe("state");
    expect(resolvePartyChairPrimaryRole("nobody", maps)).toBe(null);
    // Deprecated union helper still works
    const ids = buildPartyChairIdSet([{ chairId: national }], [{ chairId: state }]);
    expect(ids.has("national-chair")).toBe(true);
    expect(ids.has("state-chair")).toBe(true);
  });

  it("weights favorability more than national influence", () => {
    // Reversed 2026-08-19. Favorability was weighted 10 against national reach's
    // 20, but favorability is the single most decisive variable in the GENERAL
    // election — `approvalScalar` multiplies a candidate's entire vote, measured
    // at ~0.45 vote-share points per favorability point. Pricing it below reach
    // in the primary is what produced the 1956 nomination of a 4th-percentile
    // challenger into an unwinnable general. See the weight constants' doc.
    const base = calcPresidentPrimaryScore(0, 0, 0, 0, 0, 0, 0);
    const withInfluence = calcPresidentPrimaryScore(0, 0, 0, 0, 0, 500, 0);
    const withFav = calcPresidentPrimaryScore(0, 0, 0, 0, 100, 0, 0);
    expect(withFav - base).toBeGreaterThan(withInfluence - base);
  });

  it("national influence keeps growing past 100 with diminishing returns (no hard cap)", () => {
    const atHundred = calcPresidentPrimaryScore(0, 0, 0, 0, 50, 100, 50);
    const above = calcPresidentPrimaryScore(0, 0, 0, 0, 50, 200, 50);
    // The reach curve is `1 − exp(−NPI/45)` — strictly increasing forever.
    // The function rounds to 1 decimal, so NPI=200 should score noticeably
    // higher than NPI=100 (200 → 0.988 vs 100 → 0.892 on the reach side).
    expect(above).toBeGreaterThan(atHundred);
  });

  it("infamy=100 reduces presidential primary score by ~5%", () => {
    const clean = calcPresidentPrimaryScore(0, 0, 0, 0, 100, 100, 100, 0);
    const infamous = calcPresidentPrimaryScore(0, 0, 0, 0, 100, 100, 100, 100);
    // 1-decimal rounding in calcPresidentPrimaryScore introduces ~0.001
    // precision loss when the raw score doesn't land on a clean 0.1
    // boundary. The infamy penalty itself is exactly 5%; tolerance reflects
    // the rounding step, not curve drift.
    expect(infamous / clean).toBeCloseTo(0.95, 2);
  });

  it("undefined infamy leaves presidential score unchanged", () => {
    const undef = calcPresidentPrimaryScore(0, 0, 0, 0, 100, 100, 100);
    const zero = calcPresidentPrimaryScore(0, 0, 0, 0, 100, 100, 100, 0);
    expect(zero).toBe(undef);
  });
});

describe("primarySharePctSoftmax", () => {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

  it("handles empty and singleton fields", () => {
    expect(primarySharePctSoftmax([])).toEqual([]);
    expect(primarySharePctSoftmax([42])).toEqual([100]);
  });

  it("shares sum to ~100 and stay index-aligned", () => {
    const shares = primarySharePctSoftmax([90.1, 86.6, 83.5]);
    expect(sum(shares)).toBeCloseTo(100, 0);
    expect(shares[0]).toBeGreaterThan(shares[1]);
    expect(shares[1]).toBeGreaterThan(shares[2]);
  });

  it("decompresses a near-tie harder than the linear mapping", () => {
    const scores = [90.1, 86.6, 83.5];
    const soft = primarySharePctSoftmax(scores);
    const total = sum(scores);
    const linearLead = (scores[0] / total) * 100;
    // Softmax leader share exceeds the linear leader share (34.6% here → ~48%).
    expect(soft[0]).toBeGreaterThan(linearLead);
    expect(soft[0]).toBeCloseTo(48, 0);
  });

  it("is monotonic — never reorders candidates", () => {
    const shares = primarySharePctSoftmax([70, 80, 75]);
    // index 1 (score 80) is the leader, index 0 (70) the trailer
    expect(shares[1]).toBeGreaterThan(shares[2]);
    expect(shares[2]).toBeGreaterThan(shares[0]);
  });

  it("splits an all-equal field evenly", () => {
    const shares = primarySharePctSoftmax([50, 50, 50, 50]);
    for (const s of shares) expect(s).toBeCloseTo(25, 1);
  });
});

it("breaks out the exact primary score, including the non-player adjustment", () => {
  const input = {
    isPresidential: false,
    isNPP: true,
    hasPlayerInParty: true,
    candidateEcon: 2,
    candidateSocial: -1,
    partyEcon: 1,
    partySocial: 0,
    stateEconLean: 3,
    stateSocialLean: -2,
    favorability: 60,
    politicalInfluence: 36,
    infamy: 0,
  };

  const breakdown = describeRegionalPrimaryScore(input);
  expect(breakdown).toMatchObject({
    alignment: 36,
    favorability: 21,
    influence: 15,
    infamyAdjustment: 0,
    nppAdjustment: -36,
    score: 36,
  });
  expect(breakdown.score).toBe(scorePrimaryCandidate(input));
});

test("describeRegionalPrimaryScore includes campaign momentum from Support mood", () => {
  const baseInput = {
    isPresidential: false,
    isNPP: false,
    hasPlayerInParty: true,
    candidateEcon: 0,
    candidateSocial: 0,
    partyEcon: 0,
    partySocial: 0,
    favorability: 50,
    politicalInfluence: 25,
    stateEconLean: 0,
    stateSocialLean: 0,
  };
  const neutral = describeRegionalPrimaryScore({ ...baseInput, support: 50 });
  const omitted = describeRegionalPrimaryScore(baseInput);
  const surged = describeRegionalPrimaryScore({ ...baseInput, support: 100 });
  const slumped = describeRegionalPrimaryScore({ ...baseInput, support: 0 });

  expect(neutral.momentumAdjustment).toBe(0);
  expect(neutral.score).toBe(omitted.score);
  expect(surged.momentumAdjustment).toBe(10);
  expect(surged.score).toBeCloseTo(neutral.score + 10, 1);
  expect(slumped.momentumAdjustment).toBe(-10);
  expect(slumped.score).toBeCloseTo(neutral.score - 10, 1);
});
