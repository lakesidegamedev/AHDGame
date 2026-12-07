import { describe, expect, it } from "vitest";
import { canProposeResolution, tallyResolution } from "./rules";

const snapshot = {
  snapshotShares: { a: 60, b: 30, c: 10 },
  snapshotTotalShares: 100,
  votes: {} as Record<string, "yes" | "no">,
};

describe("advisory shareholder resolutions", () => {
  it("only lets a shareholder propose, and only one open resolution at a time", () => {
    const holdings = [{ characterId: "a", shares: 5 }];
    expect(canProposeResolution(holdings, "a", false)).toBe(true);
    expect(canProposeResolution(holdings, "b", false)).toBe(false);
    expect(canProposeResolution(holdings, "a", true)).toBe(false);
  });

  it("weights votes by snapshot shares, not by a later position", () => {
    expect(tallyResolution({ ...snapshot, votes: { a: "yes", c: "no" } })).toMatchObject({
      yes: 60,
      no: 10,
      castShares: 70,
      quorumMet: true,
      passed: true,
    });
  });

  it("fails without quorum even when every cast vote is yes", () => {
    expect(tallyResolution({ ...snapshot, votes: { c: "yes" } })).toMatchObject({
      quorumMet: false,
      passed: false,
    });
  });

  it("fails a tie", () => {
    expect(
      tallyResolution({
        snapshotShares: { a: 50, b: 50 },
        snapshotTotalShares: 100,
        votes: { a: "yes", b: "no" },
      }).passed
    ).toBe(false);
  });
});
