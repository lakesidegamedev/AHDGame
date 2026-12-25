import { describe, it, expect } from "vitest";
import {
  POST_ELECTION_FORMATION_WINDOW_TURNS,
  SNAP_BACKLASH_FLOOR,
  SNAP_RELIEF_CEILING,
  buildSnapLegitimacyModifierByParty,
  evaluatePostElectionFormationGuardrail,
  evaluateSnapLegitimacy,
} from "./snapLegitimacy";

describe("evaluatePostElectionFormationGuardrail", () => {
  const baseInput = {
    reason: "pm-trigger" as const,
    governmentStatus: "formed",
    hasActiveConfidenceMotion: false,
    hasActiveAppointmentVote: false,
    currentTurn: 120,
    lastElectionResolvedTurn: 110,
    governmentFormedTurn: 50,
    governingPartyId: "1",
    largestPartyId: "2",
    lostMajority: true,
    totalSeatsSupporting: 260,
    majorityThreshold: 326,
    pmVacancyDeadlineTurn: null,
  };

  it("blocks an outgoing PM who lost majority/plurality during the post-election formation window", () => {
    const result = evaluatePostElectionFormationGuardrail(baseInput);
    expect(result.blocked).toBe(true);
    expect(result.reason).toContain("Post-election formation guardrail active");
  });

  it("blocks while a confidence motion or appointment vote is active", () => {
    expect(
      evaluatePostElectionFormationGuardrail({
        ...baseInput,
        hasActiveConfidenceMotion: true,
      }).blocked
    ).toBe(true);

    expect(
      evaluatePostElectionFormationGuardrail({
        ...baseInput,
        hasActiveAppointmentVote: true,
      }).blocked
    ).toBe(true);
  });

  it("allows dissolution once the formation window expires or vacancy deadline hits deadlock", () => {
    expect(
      evaluatePostElectionFormationGuardrail({
        ...baseInput,
        currentTurn: 110 + POST_ELECTION_FORMATION_WINDOW_TURNS,
      }).blocked
    ).toBe(false);

    expect(
      evaluatePostElectionFormationGuardrail({
        ...baseInput,
        pmVacancyDeadlineTurn: 120,
      }).blocked
    ).toBe(false);
  });

  it("allows dissolution once a new government has been formed after the election", () => {
    expect(
      evaluatePostElectionFormationGuardrail({
        ...baseInput,
        governmentFormedTurn: 115,
      }).blocked
    ).toBe(false);
  });

  it("allows non-PM constitutional/automatic triggers to bypass the outgoing-PM block", () => {
    expect(
      evaluatePostElectionFormationGuardrail({
        ...baseInput,
        reason: "auto-snap",
      }).blocked
    ).toBe(false);
  });
});

describe("evaluateSnapLegitimacy", () => {
  it("penalizes an early opportunistic dissolution by a popular comfortable-majority incumbent", () => {
    const assessment = evaluateSnapLegitimacy({
      reason: "pm-trigger",
      turnsSinceLastElection: 20,
      termLengthTurns: 208,
      lostMajorityOrConfidence: false,
      governmentApproval: 65,
      seatShare: 0.62,
      majorityShare: 0.5,
    });
    expect(assessment.verdict).toBe("brazen_opportunism");
    expect(assessment.score).toBeLessThan(25);
    expect(assessment.callingPartyModifier).toBeGreaterThanOrEqual(SNAP_BACKLASH_FLOOR);
    expect(assessment.callingPartyModifier).toBeLessThan(0.93);
    expect(assessment.modifierPct).toBeLessThan(-7);
    expect(assessment.factors.length).toBeGreaterThanOrEqual(3);
  });

  it("grants neutral or mild relief bonus for a late-term deadlock/lost-majority dissolution", () => {
    const assessment = evaluateSnapLegitimacy({
      reason: "pm-trigger",
      turnsSinceLastElection: 180,
      termLengthTurns: 208,
      lostMajorityOrConfidence: true,
      governmentApproval: 36,
      seatShare: 0.44,
      majorityShare: 0.5,
    });
    expect(assessment.verdict).toBe("deadlock_relief");
    expect(assessment.score).toBeGreaterThanOrEqual(65);
    expect(assessment.callingPartyModifier).toBeGreaterThan(1);
    expect(assessment.callingPartyModifier).toBeLessThanOrEqual(SNAP_RELIEF_CEILING);
  });

  it("keeps automatic deadlock snaps neutral for parties", () => {
    const assessment = evaluateSnapLegitimacy({
      reason: "auto-snap",
      turnsSinceLastElection: 10,
      termLengthTurns: 208,
      lostMajorityOrConfidence: true,
      governmentApproval: 50,
      seatShare: 0.4,
    });
    expect(assessment.verdict).toBe("deadlock_relief");
    expect(assessment.callingPartyModifier).toBe(1);
    expect(assessment.modifierPct).toBe(0);
  });

  it("builds a party modifier map only when the modifier is non-neutral", () => {
    expect(
      buildSnapLegitimacyModifierByParty({
        callingPartyIds: ["1", "2"],
        callingPartyModifier: 1,
      })
    ).toBeUndefined();

    const map = buildSnapLegitimacyModifierByParty({
      callingPartyIds: ["1", "2"],
      callingPartyModifier: 0.92,
    });
    expect(map?.get("1")).toBe(0.92);
    expect(map?.get("2")).toBe(0.92);
  });

  it("applies coalition pact legitimacy modifiers when provided", () => {
    const base = {
      reason: "pm-trigger" as const,
      turnsSinceLastElection: 170,
      termLengthTurns: 208,
      lostMajorityOrConfidence: false,
      governmentApproval: 50,
      seatShare: 0.52,
      majorityShare: 0.5,
    };
    const partnerBroken = evaluateSnapLegitimacy({
      ...base,
      coalitionPact: {
        id: "p1",
        partnerPartyIds: ["2"],
        kind: "coalition",
        promisedCabinetSeatsByParty: {},
        redLineDomains: [],
        signedAtTurn: 50,
        status: "broken",
        brokenBy: "partner",
        breaches: [],
      },
    });
    expect(partnerBroken.callingPartyModifier).toBeCloseTo(1.03, 4);
    expect(partnerBroken.factors.some((f) => f.code === "pact_broken_by_partner")).toBe(true);

    const pmBroken = evaluateSnapLegitimacy({
      ...base,
      coalitionPact: {
        id: "p2",
        partnerPartyIds: ["2"],
        kind: "coalition",
        promisedCabinetSeatsByParty: {},
        redLineDomains: [],
        signedAtTurn: 50,
        status: "broken",
        brokenBy: "pm",
        breaches: [],
      },
    });
    expect(pmBroken.callingPartyModifier).toBeCloseTo(0.94, 4);
    expect(pmBroken.factors.some((f) => f.code === "pact_broken_by_pm")).toBe(true);

    const strained = evaluateSnapLegitimacy({
      ...base,
      coalitionPact: {
        id: "p3",
        partnerPartyIds: ["2"],
        kind: "confidence_and_supply",
        promisedCabinetSeatsByParty: {},
        redLineDomains: [],
        signedAtTurn: 50,
        status: "strained",
        brokenBy: null,
        breaches: [],
      },
    });
    expect(strained.callingPartyModifier).toBeCloseTo(0.98, 4);
    expect(strained.factors.some((f) => f.code === "pact_strained")).toBe(true);
  });
});
