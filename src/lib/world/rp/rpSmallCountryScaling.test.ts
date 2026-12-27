import { describe, expect, it } from "vitest";
import {
  clampStatesRequired,
  resolveRpFounderRequirement,
  resolveRpQuorum,
} from "./rpSmallCountryScaling";
import { formatPartyCreationRule } from "@/components/wiki/widgets/StartingStateDashboardData";

describe("resolveRpFounderRequirement", () => {
  it("requires 3 founders outside RP mode regardless of player count", () => {
    expect(resolveRpFounderRequirement({ regionMode: "full", activeHumanPlayers: 1 })).toEqual({
      minFounders: 3,
      reasonCode: "founders-not-3",
    });
    expect(resolveRpFounderRequirement({ regionMode: undefined, activeHumanPlayers: 0 })).toEqual({
      minFounders: 3,
      reasonCode: "founders-not-3",
    });
  });

  it("requires 1 founder in RP mode when 0 or 1 active human players exist", () => {
    expect(resolveRpFounderRequirement({ regionMode: "rp", activeHumanPlayers: 1 })).toEqual({
      minFounders: 1,
      reasonCode: "founders-not-1",
    });
    expect(resolveRpFounderRequirement({ regionMode: "rp", activeHumanPlayers: 0 })).toEqual({
      minFounders: 1,
      reasonCode: "founders-not-1",
    });
  });

  it("requires 2 founders in RP mode when player count is unknown or >= 2", () => {
    expect(resolveRpFounderRequirement({ regionMode: "rp" })).toEqual({
      minFounders: 2,
      reasonCode: "founders-not-2",
    });
    expect(resolveRpFounderRequirement({ regionMode: "rp", activeHumanPlayers: null })).toEqual({
      minFounders: 2,
      reasonCode: "founders-not-2",
    });
    expect(resolveRpFounderRequirement({ regionMode: "rp", activeHumanPlayers: 2 })).toEqual({
      minFounders: 2,
      reasonCode: "founders-not-2",
    });
    expect(resolveRpFounderRequirement({ regionMode: "rp", activeHumanPlayers: 12 })).toEqual({
      minFounders: 2,
      reasonCode: "founders-not-2",
    });
  });
});

describe("resolveRpQuorum", () => {
  it("returns 0 when there are no seats", () => {
    expect(
      resolveRpQuorum({
        regionMode: "rp",
        activeHumanPlayers: 1,
        totalSeats: 0,
        baseMinVotes: 3,
      })
    ).toEqual({ requiredVotes: 0, scaledForSmallCountry: false });
  });

  it("does not scale outside RP mode or above 3 active players", () => {
    expect(
      resolveRpQuorum({
        regionMode: "full",
        activeHumanPlayers: 1,
        totalSeats: 10,
        baseMinVotes: 6,
      })
    ).toEqual({ requiredVotes: 6, scaledForSmallCountry: false });
    expect(
      resolveRpQuorum({
        regionMode: "rp",
        activeHumanPlayers: 4,
        totalSeats: 10,
        baseMinVotes: 6,
      })
    ).toEqual({ requiredVotes: 6, scaledForSmallCountry: false });
  });

  it("scales cleanly for 1 to 3 players and stays >= 1 when totalSeats > 0", () => {
    expect(
      resolveRpQuorum({
        regionMode: "rp",
        activeHumanPlayers: 1,
        totalSeats: 10,
        baseMinVotes: 6,
      })
    ).toEqual({ requiredVotes: 1, scaledForSmallCountry: true });
    expect(
      resolveRpQuorum({
        regionMode: "rp",
        activeHumanPlayers: 2,
        totalSeats: 10,
        baseMinVotes: 6,
      })
    ).toEqual({ requiredVotes: 3, scaledForSmallCountry: true });
    expect(
      resolveRpQuorum({
        regionMode: "rp",
        activeHumanPlayers: 3,
        totalSeats: 10,
        baseMinVotes: 6,
      })
    ).toEqual({ requiredVotes: 5, scaledForSmallCountry: true });
    expect(
      resolveRpQuorum({
        regionMode: "rp",
        activeHumanPlayers: 1,
        totalSeats: 1,
        baseMinVotes: 1,
      })
    ).toEqual({ requiredVotes: 1, scaledForSmallCountry: false });
  });
});

describe("clampStatesRequired and formatPartyCreationRule", () => {
  it("clamps required states against live region counts", () => {
    expect(clampStatesRequired(4, 1)).toBe(1);
    expect(clampStatesRequired(4, 4)).toBe(4);
    expect(clampStatesRequired(2, 10)).toBe(2);
    expect(clampStatesRequired(3, 0)).toBe(3);
  });

  it("formats party creation rule with and without liveStateCount", () => {
    expect(formatPartyCreationRule("US")).toBe("5 regions, 10 NPPs");
    expect(formatPartyCreationRule("US", 4)).toBe("4 regions, 8 NPPs");
    expect(formatPartyCreationRule("US", 1)).toBe("1 region, 2 NPPs");
    expect(formatPartyCreationRule("UK", 1)).toBe("1 region, 1 NPPs");
  });
});
