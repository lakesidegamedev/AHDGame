import { describe, expect, it } from "vitest";
import { antitrustFilingError, antitrustVotingOpen } from "./case";

describe("court antitrust filing", () => {
  const filing = {
    attorneyGeneral: true,
    respondentId: "parent",
    targetId: "subsidiary",
    casePending: false,
    targetAvailable: true,
    holdingVerified: true,
  };

  it("requires authority, a distinct live target and a verified holding", () => {
    expect(antitrustFilingError(filing)).toBeNull();
    expect(antitrustFilingError({ ...filing, attorneyGeneral: false })).toBe(
      "not_attorney_general"
    );
    expect(antitrustFilingError({ ...filing, targetId: "parent" })).toBe("same_corporation");
    expect(antitrustFilingError({ ...filing, targetAvailable: false })).toBe("target_unavailable");
    expect(antitrustFilingError({ ...filing, holdingVerified: false })).toBe("holding_unverified");
    expect(antitrustFilingError({ ...filing, casePending: true })).toBe("case_pending");
  });

  it("closes voting exactly at the decision turn", () => {
    expect(antitrustVotingOpen(100, 111)).toBe(true);
    expect(antitrustVotingOpen(100, 112)).toBe(false);
    expect(antitrustVotingOpen(100, 99)).toBe(false);
  });
});
