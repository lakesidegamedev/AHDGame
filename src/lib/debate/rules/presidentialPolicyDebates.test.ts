import { describe, expect, it } from "vitest";
import {
  automaticPresidentialDebateResponse,
  presidentialDebateFavorability,
  presidentialPolicyDebateWindow,
} from "./presidentialPolicyDebates";

describe("presidential policy debates", () => {
  it("sets exactly one response window in each campaign phase", () => {
    const election = { startTurn: 10, primaryEndTurn: 50, endTurn: 90 };
    expect(presidentialPolicyDebateWindow(election, "primary")).toEqual({
      opensTurn: 38,
      closesTurn: 49,
    });
    expect(presidentialPolicyDebateWindow(election, "general")).toEqual({
      opensTurn: 78,
      closesTurn: 89,
    });
    expect(
      presidentialPolicyDebateWindow({ startTurn: 10, primaryEndTurn: 13 }, "primary")
    ).toEqual({ opensTurn: 11, closesTurn: 12 });
    expect(presidentialPolicyDebateWindow({}, "general")).toBeNull();
  });

  it("rewards popular and credible answers while allowing poor answers to hurt favorability", () => {
    const platform = { economic: -4, social: -4 };
    const audience = { economic: -4, social: -4 };
    expect(automaticPresidentialDebateResponse(platform)).toEqual(platform);
    expect(
      presidentialDebateFavorability({ response: { economic: -4, social: -4 }, platform, audience })
    ).toBeGreaterThan(0);
    expect(
      presidentialDebateFavorability({ response: { economic: 4, social: 4 }, platform, audience })
    ).toBeLessThan(0);
  });
});
