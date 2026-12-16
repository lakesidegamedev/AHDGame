import { describe, expect, it } from "vitest";
import {
  canProposeResolution,
  closeExpiredResolutions,
  isResolutionOpen,
  tallyResolution,
} from "./rules";

const snapshot = {
  snapshotShares: { a: 60, b: 30, c: 10 },
  snapshotTotalShares: 100,
  votes: {} as Record<string, "yes" | "no">,
};

const openResolution = {
  ...snapshot,
  openedTurn: 0,
  closesTurn: 2,
  status: "open" as const,
};

describe("advisory shareholder resolutions", () => {
  it("only lets a shareholder propose, and only one open resolution at a time", () => {
    const holdings = [{ characterId: "a", shares: 5 }];
    expect(canProposeResolution(holdings, "a", [], 1)).toBe(true);
    expect(canProposeResolution(holdings, "b", [], 1)).toBe(false);
    expect(canProposeResolution(holdings, "a", [openResolution], 1)).toBe(false);
  });

  it("lets an expired resolution close and a new quarter open", () => {
    const holdings = [{ characterId: "a", shares: 5 }];
    expect(isResolutionOpen(openResolution, 1)).toBe(true);
    expect(isResolutionOpen(openResolution, 2)).toBe(false);
    expect(canProposeResolution(holdings, "a", [openResolution], 2)).toBe(false);
    expect(canProposeResolution(holdings, "a", [openResolution], 12)).toBe(true);
  });

  it("allows only one proposal per corporation per quarter", () => {
    const holdings = [{ characterId: "a", shares: 5 }];
    const closedThisQuarter = {
      ...snapshot,
      openedTurn: 1,
      closesTurn: 3,
      status: "passed" as const,
    };
    expect(canProposeResolution(holdings, "a", [closedThisQuarter], 5)).toBe(false);
    expect(canProposeResolution(holdings, "a", [closedThisQuarter], 13)).toBe(true);
  });

  it("closes expired resolutions with the tally outcome", () => {
    const result = closeExpiredResolutions(
      [{ ...openResolution, votes: { a: "yes", c: "no" } }],
      2
    );
    expect(result.changed).toBe(true);
    expect(result.resolutions[0].status).toBe("passed");
  });

  it("leaves a live resolution open", () => {
    const result = closeExpiredResolutions([openResolution], 1);
    expect(result.changed).toBe(false);
    expect(result.resolutions[0].status).toBe("open");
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
