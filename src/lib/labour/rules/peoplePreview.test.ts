import { describe, expect, it } from "vitest";
import {
  buildOrganizePreview,
  buildPeopleWagePreview,
  buildUnionStatusSummary,
} from "./peoplePreview";

describe("peoplePreview rules", () => {
  it("computes exact wage cash delta, profit shift and unrepresented unionization drift", () => {
    const preview = buildPeopleWagePreview({
      activeWageLevel: 1.5,
      draftWageLevel: 1.0,
      labourCostPerTurn: 8_900_000,
      sectorProfitPerTurn: -1_600_000,
      costOfLivingIndex: 108,
      unemploymentRate: 4.2,
    });
    expect(preview.projectedBillPerTurn).toBeCloseTo(5_933_333.33, 0);
    expect(preview.cashDeltaPerTurn).toBeCloseTo(-2_966_666.67, 0);
    expect(preview.projectedProfitPerTurn).toBeCloseTo(1_366_666.67, 0);
    expect(preview.projectedUnionTarget).toBeGreaterThan(preview.currentUnionTarget);
    expect(preview.tracksRepresentingUnion).toBe(false);
  });

  it("tracks union approval on represented shops and improves staffing in tight pools", () => {
    const preview = buildPeopleWagePreview({
      activeWageLevel: 1.0,
      draftWageLevel: 1.25,
      labourCostPerTurn: 8_600_000,
      sectorProfitPerTurn: 111_600_000,
      representingUnionApproval: 66,
      poolTightness: 1.24,
      stateWageIndex: 1.06,
      unionWageDemand: 1.18,
    });
    expect(preview.tracksRepresentingUnion).toBe(true);
    expect(preview.currentUnionTarget).toBe(66);
    expect(preview.projectedUnionTarget).toBe(66);
    expect(preview.projectedStaffingTarget).toBeGreaterThan(preview.currentStaffingTarget);
    expect(preview.meetsUnionDemand).toBe(true);
  });

  it("matches union-busting odds and standing premium math", () => {
    const status = buildUnionStatusSummary({
      unionization: 17.5,
      labourCostPerTurn: 8_900_000,
    });
    expect(status.bustSuccessChance).toBe(53);
    expect(status.bustBackfireChance).toBe(47);
    expect(status.bustSuccessUnionization).toBe(0);
    expect(status.bustBackfireUnionization).toBe(32.5);
    expect(status.standingPremiumPct).toBeCloseTo(2.625, 3);
    expect(status.standingPremiumCostPerTurn).toBeGreaterThan(200_000);
  });

  it("predicts deterministic raid win/fail based on the +5pp approval lead", () => {
    const win = buildOrganizePreview({
      workers: 17_420,
      unionization: 48,
      representingUnionId: "rival",
      representingUnionApproval: 66,
      myUnionId: "mine",
      myUnionApproval: 74,
    });
    expect(win.mode).toBe("raid");
    expect(win.approvalEdge).toBe(8);
    expect(win.raidWillSucceed).toBe(true);
    expect(win.treasuryCost).toBe(8_000);

    const lose = buildOrganizePreview({
      workers: 17_420,
      unionization: 48,
      representingUnionId: "rival",
      representingUnionApproval: 66,
      myUnionId: "mine",
      myUnionApproval: 70,
    });
    expect(lose.approvalEdge).toBe(4);
    expect(lose.raidWillSucceed).toBe(false);
  });
});
