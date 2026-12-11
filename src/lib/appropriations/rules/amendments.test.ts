import { describe, expect, it } from "vitest";
import {
  activeOmnibusAmendmentChamber,
  buildSupplyExpirationSummary,
  diffOmnibusSupplyPlans,
  hasAmendedCurrentChamberRound,
  resolveOmnibusChamberPass,
} from "./amendments";

describe("omnibus amendment and bicameral reconciliation rules", () => {
  it("diffs program rates and escalation changes and rejects no-op amendments", () => {
    const editable = [
      { programId: "education", title: "Education", defaultPercent: 100 },
      { programId: "infrastructure", title: "Infrastructure", defaultPercent: 100 },
    ];
    const unchanged = diffOmnibusSupplyPlans(
      { lines: [{ programId: "education", percent: 125 }], escalation: { mode: "none" } },
      { lines: [{ programId: "education", percent: 125 }], escalation: { mode: "none" } },
      editable
    );
    expect(unchanged.hasChanges).toBe(false);
    expect(unchanged.changedLines).toEqual([]);

    const changed = diffOmnibusSupplyPlans(
      { lines: [{ programId: "education", percent: 50 }], escalation: { mode: "none" } },
      {
        lines: [
          { programId: "education", percent: 150 },
          { programId: "infrastructure", percent: 125 },
        ],
        escalation: { mode: "preset", annualPercent: 5 },
      },
      editable
    );
    expect(changed.hasChanges).toBe(true);
    expect(changed.escalationChanged).toBe(true);
    expect(changed.changedLines).toEqual([
      { programId: "education", title: "Education", fromPercent: 50, toPercent: 150 },
      { programId: "infrastructure", title: "Infrastructure", fromPercent: 100, toPercent: 125 },
    ]);
  });

  it("reconciles bicameral passage cleanly across unamended, single-amendment, and split-chamber ping-pong rounds", () => {
    // 1. Clean passage without amendments: House passes rev 0 -> Senate -> Senate passes rev 0 -> enrolled.
    const r1House = resolveOmnibusChamberPass({
      chamber: "house",
      amendmentRevision: 0,
      chamberApprovedRevision: undefined,
    });
    expect(r1House).toEqual({
      outcome: "send_to_chamber",
      targetStatus: "active_other",
      targetChamber: "senate",
      isBounceBack: false,
      updatedApprovedRevision: { house: 0 },
    });
    const r1SenateClean = resolveOmnibusChamberPass({
      chamber: "senate",
      amendmentRevision: 0,
      chamberApprovedRevision: { house: 0 },
    });
    expect(r1SenateClean).toEqual({
      outcome: "enrolled",
      updatedApprovedRevision: { house: 0, senate: 0 },
    });

    // 2. Senate amends to rev 1 and passes -> bounces back to House.
    const r1SenateAmended = resolveOmnibusChamberPass({
      chamber: "senate",
      amendmentRevision: 1,
      chamberApprovedRevision: { house: 0 },
    });
    expect(r1SenateAmended).toEqual({
      outcome: "send_to_chamber",
      targetStatus: "active",
      targetChamber: "house",
      isBounceBack: true,
      updatedApprovedRevision: { house: 0, senate: 1 },
    });

    // 3a. House accepts Senate's rev 1 without further amendment -> enrolled straight to President.
    const r2HouseAgrees = resolveOmnibusChamberPass({
      chamber: "house",
      amendmentRevision: 1,
      chamberApprovedRevision: { house: 0, senate: 1 },
    });
    expect(r2HouseAgrees).toEqual({
      outcome: "enrolled",
      updatedApprovedRevision: { house: 1, senate: 1 },
    });

    // 3b. Split chambers: House amends again to rev 2 and passes -> bounces back to Senate.
    const r2HouseCounter = resolveOmnibusChamberPass({
      chamber: "house",
      amendmentRevision: 2,
      chamberApprovedRevision: { house: 0, senate: 1 },
    });
    expect(r2HouseCounter).toEqual({
      outcome: "send_to_chamber",
      targetStatus: "active_other",
      targetChamber: "senate",
      isBounceBack: true,
      updatedApprovedRevision: { house: 2, senate: 1 },
    });

    // 4. Senate passes rev 2 without further changes -> enrolled.
    const r2SenateAgrees = resolveOmnibusChamberPass({
      chamber: "senate",
      amendmentRevision: 2,
      chamberApprovedRevision: { house: 2, senate: 1 },
    });
    expect(r2SenateAgrees).toEqual({
      outcome: "enrolled",
      updatedApprovedRevision: { house: 2, senate: 2 },
    });
  });

  it("tracks one amendment per chamber visit and resets on bounce-back rounds", () => {
    const houseRound0 = {
      countryId: "US",
      category: "appropriations",
      status: "active",
      currentChamber: "house",
      supplyPlan: { kind: "omnibus" },
      pingPongRound: 0,
      supplyAmendments: [{ chamber: "house" as const, round: 0 }],
    };
    expect(activeOmnibusAmendmentChamber(houseRound0)).toBe("house");
    expect(hasAmendedCurrentChamberRound(houseRound0)).toBe(true);
    expect(hasAmendedCurrentChamberRound({ ...houseRound0, pingPongRound: 1 })).toBe(false);
  });

  it("computes exact inclusive budget expiration countdowns and shutdown states", () => {
    const open = buildSupplyExpirationSummary({
      status: "opening",
      currentTurn: 39,
      fundedThrough: 39,
      activeOmnibus: {
        billId: "b1",
        title: "FY 2028 Omnibus",
        chamber: "senate",
        amendmentRevision: 1,
        pingPongRound: 1,
      },
    });
    expect(open).toMatchObject({
      status: "opening",
      fundedThrough: 39,
      expiresOnTurn: 40,
      turnsRemaining: 1,
      expired: false,
      activeOmnibusBillId: "b1",
      activeOmnibusChamber: "senate",
      activeOmnibusRevision: 1,
      activeOmnibusPingPongRound: 1,
    });

    const shutdown = buildSupplyExpirationSummary({
      status: "shutdown",
      currentTurn: 40,
      fundedThrough: null,
      activeOmnibus: null,
    });
    expect(shutdown).toMatchObject({
      status: "shutdown",
      expiresOnTurn: null,
      turnsRemaining: 0,
      expired: true,
    });
  });
});
