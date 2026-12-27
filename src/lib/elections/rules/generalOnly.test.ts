import { describe, expect, it } from "vitest";
import {
  isGeneralOnlyElection,
  isUnlimitedPartyCandidatesElection,
} from "./generalOnly";

describe("generalOnly helpers", () => {
  it("detects general-only elections by primaryDurationHours === 0", () => {
    expect(isGeneralOnlyElection({ primaryDurationHours: 0 })).toBe(true);
    expect(isGeneralOnlyElection({ primaryDurationHours: 24 })).toBe(false);
    expect(isGeneralOnlyElection({})).toBe(false);
  });

  it("detects general-only elections by primaryEndTurn <= startTurn", () => {
    expect(isGeneralOnlyElection({ startTurn: 10, primaryEndTurn: 10 })).toBe(true);
    expect(isGeneralOnlyElection({ startTurn: 10, primaryEndTurn: 8 })).toBe(true);
    expect(isGeneralOnlyElection({ startTurn: 10, primaryEndTurn: 22 })).toBe(false);
    expect(isGeneralOnlyElection({ startTurn: 10, primaryEndTurn: null })).toBe(false);
  });

  it("allows unlimited party candidates for general-only races or RP mode", () => {
    expect(
      isUnlimitedPartyCandidatesElection({ startTurn: 10, primaryEndTurn: 10 }, "full")
    ).toBe(true);
    expect(
      isUnlimitedPartyCandidatesElection({ startTurn: 10, primaryEndTurn: 34 }, "rp")
    ).toBe(true);
    expect(
      isUnlimitedPartyCandidatesElection({ startTurn: 10, primaryEndTurn: 34 }, "full")
    ).toBe(false);
    expect(
      isUnlimitedPartyCandidatesElection({ primaryDurationHours: 24 }, undefined)
    ).toBe(false);
  });
});
