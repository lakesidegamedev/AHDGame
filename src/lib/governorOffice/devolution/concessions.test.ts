import { describe, expect, it } from "vitest";
import {
  CONCESSION_PRESETS,
  computeDeclineConsequences,
  computeRevokeBacklash,
  validateThresholdOverride,
} from "./concessions";

describe("sovereignty concessions rules", () => {
  it("escalates decline consequences when desire is high or denials repeat", () => {
    const first = computeDeclineConsequences({
      desire: 64,
      consecutiveDeclines: 0,
      hasActiveConcession: false,
    });
    const repeated = computeDeclineConsequences({
      desire: 78,
      consecutiveDeclines: 2,
      hasActiveConcession: false,
    });
    expect(first.desireBump).toBe(5);
    expect(first.requiresEscalationNotice).toBe(false);
    expect(repeated.desireBump).toBe(12);
    expect(repeated.regionalApprovalPenalty).toBe(-5);
    expect(repeated.requiresEscalationNotice).toBe(true);
  });

  it("softens decline penalties when an active concession compact is in force", () => {
    const mitigated = computeDeclineConsequences({
      desire: 76,
      consecutiveDeclines: 1,
      hasActiveConcession: true,
    });
    expect(mitigated.desireBump).toBe(4);
    expect(mitigated.requiresEscalationNotice).toBe(false);
  });

  it("doubles desire rebound when revoking a concession early", () => {
    const backlash = computeRevokeBacklash(CONCESSION_PRESETS.infrastructure_compact);
    expect(backlash.desireRebound).toBe(16);
    expect(backlash.regionalApprovalPenalty).toBe(-6);
  });

  it("rejects unpassable statutory referendum thresholds", () => {
    expect(validateThresholdOverride({ yesThresholdPct: 55, turnoutThresholdPct: 60 }).ok).toBe(
      true
    );
    expect(validateThresholdOverride({ yesThresholdPct: 75 }).ok).toBe(false);
    expect(validateThresholdOverride({ turnoutThresholdPct: 80 }).ok).toBe(false);
  });
});
