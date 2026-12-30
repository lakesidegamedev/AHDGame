import { describe, expect, it } from "vitest";
import {
  canonicalPairKey,
  clampStandingScore,
  standingDeltaForResponse,
  validateThreadPayload,
} from "./diplomaticThreads";

describe("diplomaticThreads rules", () => {
  it("normalizes canonical country pair ordering and clamps standing scores", () => {
    expect(canonicalPairKey("US", "BR")).toEqual({
      id: "BR:US",
      countryA: "BR",
      countryB: "US",
    });
    expect(clampStandingScore(180)).toBe(100);
    expect(clampStandingScore(-140)).toBe(-100);
  });

  it("requires a consequence on ultimatums and bounds deadline turns", () => {
    const missing = validateThreadPayload({
      fromCountry: "US",
      toCountry: "RU",
      intent: "ultimatum",
      subject: "Withdraw forces",
      body: "Withdraw within 24 turns or face full sanctions.",
      currentTurn: 10,
    });
    expect(missing.ok).toBe(false);

    const valid = validateThreadPayload({
      fromCountry: "US",
      toCountry: "RU",
      intent: "ultimatum",
      subject: "Withdraw forces",
      body: "Withdraw within 24 turns or face full sanctions.",
      currentTurn: 10,
      deadlineTurns: 2,
      ultimatumConsequence: { kind: "embargo_all", durationTurns: 36 },
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.deadlineTurn).toBe(16); // clamped to ULTIMATUM_MIN_TURNS (6)
      expect(valid.value.ultimatumConsequence?.kind).toBe("embargo_all");
    }
  });

  it("applies harsher penalties for broken pacts and fired ultimatums", () => {
    expect(standingDeltaForResponse("non_aggression_pact", "break_pact")).toBeLessThan(0);
    expect(standingDeltaForResponse("ultimatum", "ultimatum_fired")).toBeLessThan(0);
    expect(standingDeltaForResponse("bilateral_defense_pact", "accept")).toBeGreaterThan(0);
  });
});
