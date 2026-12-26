import { describe, expect, it } from "vitest";
import { resolveCrisisPair } from "./sovereigntyCrisis";

describe("sovereigntyCrisis rules", () => {
  it("reopens talks when both sides choose return_to_talks", () => {
    const out = resolveCrisisPair({
      nationalChoice: "return_to_talks",
      regionalChoice: "return_to_talks",
      currentEscalation: 40,
    });
    expect(out.outcome).toBe("reopen_negotiation");
    expect(out.nextEscalation).toBe(25);
    expect(out.triggersCrisisV2).toBe(false);
  });

  it("settles the standoff on mutual autonomy compact", () => {
    const out = resolveCrisisPair({
      nationalChoice: "special_autonomy_settlement",
      regionalChoice: "accept_autonomy_settlement",
      currentEscalation: 45,
    });
    expect(out.outcome).toBe("autonomy_settlement");
    expect(out.desireDelta).toBe(-25);
  });

  it("escalates hardline pairs into Crisis v2 at >= 85 escalation", () => {
    const out = resolveCrisisPair({
      nationalChoice: "funding_freeze_pressure",
      regionalChoice: "unilateral_declaration_vote",
      currentEscalation: 40,
    });
    expect(out.outcome).toBe("escalated");
    expect(out.nextEscalation).toBe(95);
    expect(out.triggersCrisisV2).toBe(true);
    expect(out.bondSpreadBps).toBeGreaterThan(0);
  });
});
