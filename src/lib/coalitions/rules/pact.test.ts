import { describe, it, expect } from "vitest";
import type { CoalitionPact, CoalitionPactBreach } from "@/lib/db/types/governmentFormation";
import {
  MAX_COALITION_PACT_BREACHES,
  PACT_LEGITIMACY_PARTNER_BROKEN,
  PACT_LEGITIMACY_PM_BROKEN,
  PACT_LEGITIMACY_STRAINED,
  applyPactBreach,
  applyPactConfidenceDrop,
  evaluateCabinetQuotaCompliance,
  evaluateRedLineBreach,
  pactSnapLegitimacyModifier,
} from "./pact";

function makePact(overrides: Partial<CoalitionPact> = {}): CoalitionPact {
  return {
    id: "pact-1",
    partnerPartyIds: ["2", "3"],
    kind: "coalition",
    promisedCabinetSeatsByParty: { "2": 3, "3": 1 },
    redLineDomains: ["healthcare", "taxation"],
    signedAtTurn: 100,
    status: "active",
    brokenBy: null,
    breaches: [],
    ...overrides,
  };
}

describe("evaluateCabinetQuotaCompliance", () => {
  it("returns compliant when pact is absent or all promised seats are filled", () => {
    expect(evaluateCabinetQuotaCompliance(null, {})).toEqual({ compliant: true, deficits: [] });
    expect(evaluateCabinetQuotaCompliance(makePact(), { "2": 3, "3": 2 })).toEqual({
      compliant: true,
      deficits: [],
    });
  });

  it("reports under-allocated partner parties with exact deficit counts", () => {
    const result = evaluateCabinetQuotaCompliance(makePact(), { "2": 1 });
    expect(result.compliant).toBe(false);
    expect(result.deficits).toEqual([
      { partyId: "2", promised: 3, current: 1, deficit: 2 },
      { partyId: "3", promised: 1, current: 0, deficit: 1 },
    ]);
  });

  it("ignores zero or non-finite promises", () => {
    const pact = makePact({ promisedCabinetSeatsByParty: { "2": 0, "3": Number.NaN } });
    expect(evaluateCabinetQuotaCompliance(pact, {})).toEqual({ compliant: true, deficits: [] });
  });
});

describe("evaluateRedLineBreach", () => {
  it("detects a breach when a bill matches a red-line domain and governing party voted for while a partner voted against", () => {
    const breach = evaluateRedLineBreach(makePact(), {
      billId: "bill-42",
      billTitle: "Health Reform Act",
      policyDomain: "  Healthcare ",
      governingPartyId: "1",
      governingPartyVote: "for",
      partnerVotesByParty: { "2": "for", "3": "against" },
      turn: 112,
    });
    expect(breach).not.toBeNull();
    expect(breach?.kind).toBe("policy_red_line");
    expect(breach?.partyId).toBe("3");
    expect(breach?.billId).toBe("bill-42");
    expect(breach?.policyDomain).toBe("healthcare");
    expect(breach?.turn).toBe(112);
  });

  it("returns null when domain is not a red line, governing party did not vote for, or no partner opposed", () => {
    expect(
      evaluateRedLineBreach(makePact(), {
        billId: "bill-1",
        policyDomain: "defense",
        governingPartyId: "1",
        governingPartyVote: "for",
        partnerVotesByParty: { "2": "against" },
        turn: 110,
      })
    ).toBeNull();

    expect(
      evaluateRedLineBreach(makePact(), {
        billId: "bill-2",
        policyDomain: "healthcare",
        governingPartyId: "1",
        governingPartyVote: "abstain",
        partnerVotesByParty: { "2": "against" },
        turn: 110,
      })
    ).toBeNull();

    expect(
      evaluateRedLineBreach(makePact(), {
        billId: "bill-3",
        policyDomain: "healthcare",
        governingPartyId: "1",
        governingPartyVote: "for",
        partnerVotesByParty: { "2": "for", "3": "abstain" },
        turn: 110,
      })
    ).toBeNull();
  });

  it("returns null when pact is already broken", () => {
    expect(
      evaluateRedLineBreach(makePact({ status: "broken", brokenBy: "pm" }), {
        billId: "bill-4",
        policyDomain: "healthcare",
        governingPartyId: "1",
        governingPartyVote: "for",
        partnerVotesByParty: { "2": "against" },
        turn: 115,
      })
    ).toBeNull();
  });
});

describe("applyPactBreach", () => {
  it("transitions active -> strained on first breach and strained -> broken on second breach", () => {
    const b1: CoalitionPactBreach = {
      id: "b1",
      kind: "policy_red_line",
      partyId: "2",
      turn: 101,
      summary: "First breach",
    };
    const b2: CoalitionPactBreach = {
      id: "b2",
      kind: "cabinet_quota",
      partyId: "3",
      turn: 102,
      summary: "Second breach",
    };

    const strained = applyPactBreach(makePact(), b1);
    expect(strained.status).toBe("strained");
    expect(strained.brokenBy).toBeNull();
    expect(strained.breaches).toHaveLength(1);

    const broken = applyPactBreach(strained, b2);
    expect(broken.status).toBe("broken");
    expect(broken.brokenBy).toBe("pm");
    expect(broken.breaches).toHaveLength(2);
  });

  it("breaks immediately with proper attribution on withdrawal breaches", () => {
    const partnerOut = applyPactBreach(makePact(), {
      id: "w1",
      kind: "partner_withdrawal",
      partyId: "2",
      turn: 105,
      summary: "Partner exited",
    });
    expect(partnerOut.status).toBe("broken");
    expect(partnerOut.brokenBy).toBe("partner");

    const pmOut = applyPactBreach(makePact(), {
      id: "w2",
      kind: "pm_withdrawal",
      partyId: "1",
      turn: 106,
      summary: "PM ended pact",
    });
    expect(pmOut.status).toBe("broken");
    expect(pmOut.brokenBy).toBe("pm");
  });

  it("caps stored breaches to the 10 most recent entries", () => {
    let pact = makePact();
    for (let i = 1; i <= 14; i += 1) {
      pact = applyPactBreach(pact, {
        id: `b-${i}`,
        kind: "policy_red_line",
        partyId: "2",
        turn: 100 + i,
        summary: `Breach ${i}`,
      });
    }
    expect(pact.breaches).toHaveLength(MAX_COALITION_PACT_BREACHES);
    expect(pact.breaches[0].id).toBe("b-5");
    expect(pact.breaches[9].id).toBe("b-14");
  });
});

describe("pactSnapLegitimacyModifier", () => {
  it("returns bounded modifiers for active, strained, PM-broken, and partner-broken pacts", () => {
    expect(pactSnapLegitimacyModifier(null)).toBe(0);
    expect(pactSnapLegitimacyModifier(makePact({ status: "active" }))).toBe(0);
    expect(pactSnapLegitimacyModifier(makePact({ status: "strained" }))).toBe(
      PACT_LEGITIMACY_STRAINED
    );
    expect(pactSnapLegitimacyModifier(makePact({ status: "broken", brokenBy: "pm" }))).toBe(
      PACT_LEGITIMACY_PM_BROKEN
    );
    expect(pactSnapLegitimacyModifier(makePact({ status: "broken", brokenBy: "partner" }))).toBe(
      PACT_LEGITIMACY_PARTNER_BROKEN
    );
  });
});

describe("applyPactConfidenceDrop", () => {
  it("clamps confidence gauge within [0, 100]", () => {
    expect(applyPactConfidenceDrop(60, 15)).toBe(45);
    expect(applyPactConfidenceDrop(8, 15)).toBe(0);
    expect(applyPactConfidenceDrop(105, 0)).toBe(100);
  });
});
