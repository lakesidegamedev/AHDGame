import { describe, expect, it } from "vitest";
import { CAMPAIGN_WINDOW_TURNS } from "@/lib/constants/referendum";
import { aggregateYesShare } from "@/lib/referendum/cohortEngine";
import {
  openGermanReferendumWindow,
  campaignGermanReferendum,
  closeGermanReferendum,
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
  it("records a paired result once and leaves an approved merger gated", () => {
    const ballots = window();
    ballots.west.campaignSpendUnits = { yes: 1000, no: 0 };
    ballots.east.campaignSpendUnits = { yes: 1000, no: 0 };
    const record = { id: "ballot", status: "campaigning" as const, window: ballots };
    expect(closeGermanReferendum(record, ballots.closesTurn - 1)).toBe(record);
    expect(closeGermanReferendum(record, Number.NaN)).toBe(record);
    const closed = closeGermanReferendum(record, ballots.closesTurn);
    expect(closed.status).toBe("approved_pending_reunification");
    expect(closeGermanReferendum(closed, ballots.closesTurn + 10)).toBe(closed);
    ballots.east.campaignSpendUnits = { yes: 0, no: 1000 };
    expect(closeGermanReferendum(record, ballots.closesTurn).status).toBe("rejected");
  });
  it("applies ordinary campaign cards to the chosen electorate only", () => {
    const original = window();
    const result = campaignGermanReferendum({
      window: original,
      turn: 12,
      electorate: "east",
      side: "yes",
      presetId: "press_conference",
      target: "whole",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result).toMatchObject({ actions: 1, funds: 40000 });
    expect(result.window.west).toEqual(original.west);
    expect(result.window.east.modifiers?.[0].leanMod).toBeGreaterThan(0);
    expect(original.east.modifiers).toBeUndefined();
  });

  it("rejects campaign actions outside the shared window or on unknown targets", () => {
    const ballot = window();
    const action = {
      window: ballot,
      turn: 12,
      electorate: "east" as const,
      side: "no" as const,
      presetId: "press_conference",
      target: "whole" as const,
    };
    expect(campaignGermanReferendum({ ...action, turn: 11 }).ok).toBe(false);
    expect(campaignGermanReferendum({ ...action, turn: ballot.closesTurn }).ok).toBe(false);
    expect(campaignGermanReferendum({ ...action, presetId: "missing" }).ok).toBe(false);
    expect(campaignGermanReferendum({ ...action, target: { groupId: "missing" } }).ok).toBe(false);
  });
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
