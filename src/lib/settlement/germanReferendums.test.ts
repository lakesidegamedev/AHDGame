import { describe, expect, it } from "vitest";
import { CAMPAIGN_WINDOW_TURNS } from "@/lib/constants/referendum";
import { aggregateYesShare } from "@/lib/referendum/cohortEngine";
import {
  openGermanReferendumWindow,
  resolveGermanReferendumWindow,
  type GermanElectorateRegion,
} from "./germanReferendums";

function region(regionId: string, population: number, turnout: number): GermanElectorateRegion {
  return {
    regionId,
    population,
    sections: [{ dim: "age", buckets: [{ id: "adults", sharePct: 100, turnout }] }],
  };
}

function window() {
  return openGermanReferendumWindow({
    nowTurn: 12,
    west: [region("west-a", 100, 70), region("west-b", 300, 90)],
    east: [region("east-a", 900, 60)],
  });
}

describe("paired German referendums", () => {
  it("weights each electorate independently and starts both at neutral support", () => {
    const ballots = window();
    expect(ballots.closesTurn).toBe(12 + CAMPAIGN_WINDOW_TURNS);
    expect(ballots.west.cohorts.map(({ share }) => share)).toEqual([0.25, 0.75]);
    expect(ballots.east.cohorts.map(({ share }) => share)).toEqual([1]);
    expect(aggregateYesShare(ballots.west.cohorts, [], 0)).toBeCloseTo(50);
    expect(aggregateYesShare(ballots.east.cohorts, [], 0)).toBeCloseTo(50);
  });

  it("requires two yes votes and uses a stable result at or after the shared closing turn", () => {
    const ballots = window();
    ballots.west.campaignSpendUnits = { yes: 1000, no: 0 };
    ballots.east.campaignSpendUnits = { yes: 0, no: 1000 };
    expect(resolveGermanReferendumWindow(ballots, "test", ballots.closesTurn - 1)).toBeNull();
    const first = resolveGermanReferendumWindow(ballots, "test", ballots.closesTurn);
    expect(first).toMatchObject({
      west: { passed: true, turnout: 85 },
      east: { passed: false, turnout: 60 },
      passed: false,
    });
    expect(resolveGermanReferendumWindow(ballots, "test", ballots.closesTurn + 2)).toEqual(first);
    ballots.east.campaignSpendUnits = { yes: 1000, no: 0 };
    expect(resolveGermanReferendumWindow(ballots, "test", ballots.closesTurn)?.passed).toBe(true);
  });

  it("refuses an electorate with repeated regional data", () => {
    const duplicate = region("west-a", 100, 70);
    expect(() =>
      openGermanReferendumWindow({
        nowTurn: 12,
        west: [duplicate, duplicate],
        east: [region("east-a", 900, 60)],
      })
    ).toThrow(/complete electorate/);
  });
});
