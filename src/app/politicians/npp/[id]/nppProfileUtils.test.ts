import { describe, expect, it } from "vitest";
import {
  describeDonorsPull,
  describeForcePull,
  formatForceValue,
  roundForce,
  sumRoundedForces,
} from "@/lib/npp/crossPressureDisplay";
import {
  buildNppSummary,
  describePersonalityLevel,
  formatStatusLabel,
  formatTurnTiming,
} from "./nppProfileUtils";

describe("crossPressureDisplay", () => {
  it("rounds raw floating point forces cleanly and eliminates -0", () => {
    expect(roundForce(35.25304055228746)).toBe(35.3);
    expect(roundForce(-10.8)).toBe(-10.8);
    expect(roundForce(-0)).toBe(0);
    expect(roundForce(Number.NaN)).toBe(0);
    expect(roundForce(140)).toBe(100);
    expect(roundForce(-140)).toBe(-100);
  });

  it("formats signed force values cleanly without trailing zeros", () => {
    expect(formatForceValue(35.25304055228746)).toBe("+35.3");
    expect(formatForceValue(-18)).toBe("-18");
    expect(formatForceValue(0)).toBe("0");
  });

  it("describes directional pulls toward Aye or Nay", () => {
    expect(describeForcePull(35.25304055228746)).toEqual({
      direction: "aye",
      label: "+35.3 Aye",
    });
    expect(describeForcePull(-18)).toEqual({
      direction: "nay",
      label: "-18 Nay",
    });
    expect(describeForcePull(0)).toEqual({
      direction: "neutral",
      label: "No pull",
    });
  });

  it("sums rounded forces consistently", () => {
    expect(
      sumRoundedForces({
        ideology: -18,
        whip: 35.25304055228746,
        district: 0,
        donors: -10.8,
        lobbying: 0,
      })
    ).toBe(6.5);
  });

  it("rewrites legacy donor labels into plain English", () => {
    expect(
      describeDonorsPull("L3 donor base - stance opposes bill - donors push AGAINST", -10.8)
    ).toBe("Level 3 donor base opposes this bill.");
    expect(
      describeDonorsPull("L2 donor base - stance aligns with bill - donors push FOR", 12)
    ).toBe("Level 2 donor base backs this bill.");
    expect(describeDonorsPull("No donor base - donors silent on this vote", 0)).toBe(
      "No donor base backing this vote."
    );
  });
});

describe("nppProfileUtils", () => {
  it("formats turn timing with relative turn distance and game month", () => {
    expect(
      formatTurnTiming(184, {
        currentTurn: 809,
        startingYear: 2019,
      })
    ).toEqual({
      turnLabel: "Turn 184",
      relative: "625 turns ago",
      gameMonth: "Oct 2022",
      turnsAgo: 625,
    });

    expect(
      formatTurnTiming(809, {
        currentTurn: 809,
        startingYear: 2019,
      }).relative
    ).toBe("This turn");
  });

  it("labels personality tiers cleanly", () => {
    expect(describePersonalityLevel(82)).toBe("High");
    expect(describePersonalityLevel(50)).toBe("Moderate");
    expect(describePersonalityLevel(25)).toBe("Low");
  });

  it("builds a specific plain-English summary without boilerplate", () => {
    const summary = buildNppSummary({
      npp: {
        name: "Jane Doe",
        party: "1",
        currentOffice: { type: "senate", state: "CA" },
        retiredAt: null,
        policies: { economic: -2, social: 1 },
        personality: { loyalty: 80, ambition: 60, stubbornness: 30 },
        politicalInfluence: 40,
        favorability: 55,
        politicalMemory: [],
      },
      partyName: "Democratic Party",
      stateName: "California",
      officeLabel: "Senator (CA)",
      currentTurn: 809,
    });

    expect(summary).toContain("Jane Doe is a Democratic Party politician from California");
    expect(summary).toContain("currently serving as Senator (CA)");
    expect(summary).not.toContain("AI-controlled figure");
  });

  it("formats snake_case status strings cleanly for display", () => {
    expect(formatStatusLabel("campaigning")).toBe("Campaigning");
    expect(formatStatusLabel("veto_override")).toBe("Veto Override");
  });
});
