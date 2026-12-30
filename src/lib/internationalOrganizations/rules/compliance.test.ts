import { describe, expect, it } from "vitest";
import { complianceStageForStrikes, evaluateOrgCompliance } from "./compliance";

describe("org compliance ladder", () => {
  it("escalates cleanly from notice -> aid freeze -> voting suspended -> expulsion", () => {
    expect(complianceStageForStrikes(0)).toBe("compliant");
    expect(complianceStageForStrikes(1)).toBe("infringement_notice");
    expect(complianceStageForStrikes(2)).toBe("aid_freeze");
    expect(complianceStageForStrikes(3)).toBe("voting_suspended");
    expect(complianceStageForStrikes(4)).toBe("expulsion_eligible");
  });

  it("accumulates strikes for dues, pledge shortfalls, and defied ceasefires", () => {
    const res = evaluateOrgCompliance({
      previousStrikes: 1,
      duesInArrears: true,
      requiresDefensePledge: true,
      defenseSharePct: 1.2,
      defiedCeasefire: true,
    });
    expect(res.strikes).toBe(5);
    expect(res.stage).toBe("expulsion_eligible");
    expect(res.reasons.length).toBe(3);
  });

  it("clears penalties while a temporary waiver is active", () => {
    const res = evaluateOrgCompliance({
      previousStrikes: 3,
      duesInArrears: true,
      waiverActive: true,
    });
    expect(res.stage).toBe("compliant");
    expect(res.strikes).toBe(0);
  });
});
