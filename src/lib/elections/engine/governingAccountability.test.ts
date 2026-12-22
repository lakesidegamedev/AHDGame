import { describe, expect, it } from "vitest";
import {
  buildAccountabilityModifierByParty,
  CABINET_SCANDAL_PENALTY_CAP,
  computeGoverningAccountability,
  MAX_GOVERNING_ACCOUNTABILITY_DRAG,
  SOVEREIGN_CRISIS_PENALTY_CAP,
  WAR_EXHAUSTION_PENALTY_CAP,
} from "./governingAccountability";

describe("governingAccountability", () => {
  it("stays neutral when war, sovereign budget, cabinet, and impeachments are healthy", () => {
    const out = computeGoverningAccountability({
      currentTurn: 800,
      warExhaustion: 0,
      warApprovalTotal: 0,
      sovereignCrisisState: "normal",
      lastDefaultTurn: null,
      imfSovereignBailoutActive: false,
      actingCabinetCount: 0,
      recentRejectedNominationsCount: 0,
      activeOrRecentImpeachments: [],
    });
    expect(out.warDrag).toBe(0);
    expect(out.sovereignDrag).toBe(0);
    expect(out.scandalDrag).toBe(0);
    expect(out.nationalPartyDrag).toBe(0);
  });

  it("penalizes deep war exhaustion up to WAR_EXHAUSTION_PENALTY_CAP", () => {
    const mild = computeGoverningAccountability({ currentTurn: 800, warExhaustion: -6 });
    const severe = computeGoverningAccountability({ currentTurn: 800, warExhaustion: -25 });
    expect(mild.warDrag).toBeGreaterThan(0);
    expect(severe.warDrag).toBeCloseTo(WAR_EXHAUSTION_PENALTY_CAP, 10);
  });

  it("penalizes active sovereign default and IMF bailout and decays post-default over 96 turns", () => {
    const onDefault = computeGoverningAccountability({
      currentTurn: 800,
      sovereignCrisisState: "crisisPending",
      lastDefaultTurn: 800,
      imfSovereignBailoutActive: true,
    });
    expect(onDefault.sovereignDrag).toBeCloseTo(SOVEREIGN_CRISIS_PENALTY_CAP, 10);

    const halfway = computeGoverningAccountability({
      currentTurn: 848,
      sovereignCrisisState: "recovering",
      lastDefaultTurn: 800,
      imfSovereignBailoutActive: false,
    });
    expect(halfway.sovereignDrag).toBeCloseTo(0.05, 10);

    const expired = computeGoverningAccountability({
      currentTurn: 900,
      sovereignCrisisState: "normal",
      lastDefaultTurn: 800,
      imfSovereignBailoutActive: false,
    });
    expect(expired.sovereignDrag).toBe(0);
  });

  it("aggregates cabinet failures and national impeachments under CABINET_SCANDAL_PENALTY_CAP", () => {
    const out = computeGoverningAccountability({
      currentTurn: 800,
      actingCabinetCount: 6,
      recentRejectedNominationsCount: 3,
      activeOrRecentImpeachments: [{ targetOffice: "president" }],
    });
    expect(out.scandalDrag).toBeCloseTo(CABINET_SCANDAL_PENALTY_CAP, 10);
  });

  it("caps combined national party drag and builds modifiers only for governing parties in the race", () => {
    const out = computeGoverningAccountability({
      currentTurn: 800,
      warExhaustion: -25,
      sovereignCrisisState: "crisisPending",
      lastDefaultTurn: 800,
      imfSovereignBailoutActive: true,
      actingCabinetCount: 6,
      recentRejectedNominationsCount: 4,
      activeOrRecentImpeachments: [{ targetOffice: "president" }],
    });
    expect(out.nationalPartyDrag).toBeCloseTo(MAX_GOVERNING_ACCOUNTABILITY_DRAG, 10);

    const modifiers = buildAccountabilityModifierByParty({
      dragFraction: out.nationalPartyDrag,
      governingPartyIds: new Set(["1", "3"]),
      partyIdsInRace: new Set(["1", "2"]),
    });
    expect(modifiers.get("1")).toBeCloseTo(1 - MAX_GOVERNING_ACCOUNTABILITY_DRAG, 10);
    expect(modifiers.has("2")).toBe(false);
    expect(modifiers.has("3")).toBe(false);
  });
});
