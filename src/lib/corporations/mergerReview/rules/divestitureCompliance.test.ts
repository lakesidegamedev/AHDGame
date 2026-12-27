import { describe, expect, it } from "vitest";
import {
  buildDivestitureComplianceProgress,
  evaluateDivestitureCompliance,
} from "./divestitureCompliance";

describe("evaluateDivestitureCompliance", () => {
  it("clears when the controlled group holds zero active sectors of the ordered type", () => {
    const result = evaluateDivestitureCompliance({
      countryId: "US",
      thresholdPercent: 50,
      sharePercent: 60,
      groupSectorCount: 0,
      hasIndustryBasis: true,
    });
    expect(result).toEqual({
      satisfied: true,
      reason: "no_sectors_held",
      sharePercent: 0,
      thresholdPercent: 50,
    });
  });

  it("clears when market share falls strictly below the threshold", () => {
    const result = evaluateDivestitureCompliance({
      countryId: "US",
      thresholdPercent: 50,
      sharePercent: 49.99,
      groupSectorCount: 3,
      hasIndustryBasis: true,
    });
    expect(result.satisfied).toBe(true);
    expect(result.reason).toBe("below_threshold");
  });

  it("remains unsatisfied at or above the threshold", () => {
    expect(
      evaluateDivestitureCompliance({
        countryId: "US",
        thresholdPercent: 50,
        sharePercent: 50,
        groupSectorCount: 2,
        hasIndustryBasis: true,
      }).satisfied
    ).toBe(false);

    expect(
      evaluateDivestitureCompliance({
        countryId: "US",
        thresholdPercent: 50,
        sharePercent: 62.5,
        groupSectorCount: 4,
        hasIndustryBasis: true,
      }).satisfied
    ).toBe(false);
  });

  it("rejects invalid orders cleanly without falsely clearing", () => {
    const result = evaluateDivestitureCompliance({
      countryId: "",
      thresholdPercent: 50,
      sharePercent: 0,
      groupSectorCount: 0,
    });
    expect(result.satisfied).toBe(false);
    expect(result.reason).toBe("invalid_order");
  });
});

describe("buildDivestitureComplianceProgress", () => {
  it("reports turns remaining and zero fine rate before dueTurn", () => {
    const progress = buildDivestitureComplianceProgress({
      countryId: "US",
      thresholdPercent: 50,
      dueTurn: 520,
      currentSharePercent: 64.2,
      groupSectorCount: 5,
      currentTurn: 512,
    });
    expect(progress).toEqual({
      currentSharePercent: 64.2,
      thresholdPercent: 50,
      groupSectorCount: 5,
      dueTurn: 520,
      turnsRemaining: 8,
      turnsOverdue: 0,
      isOverdue: false,
      currentFineRate: 0,
      nextFineRate: null,
      nextEscalationInTurns: null,
      satisfied: false,
    });
  });

  it("reports escalating fine tiers and turns to next escalation when overdue", () => {
    const tier1 = buildDivestitureComplianceProgress({
      countryId: "US",
      thresholdPercent: 50,
      dueTurn: 500,
      currentSharePercent: 58,
      groupSectorCount: 3,
      currentTurn: 505,
    });
    expect(tier1.isOverdue).toBe(true);
    expect(tier1.turnsOverdue).toBe(5);
    expect(tier1.currentFineRate).toBe(0.05);
    expect(tier1.nextFineRate).toBe(0.1);
    expect(tier1.nextEscalationInTurns).toBe(8);

    const capped = buildDivestitureComplianceProgress({
      countryId: "US",
      thresholdPercent: 50,
      dueTurn: 500,
      currentSharePercent: 58,
      groupSectorCount: 3,
      currentTurn: 560,
    });
    expect(capped.currentFineRate).toBe(0.3);
    expect(capped.nextFineRate).toBeNull();
    expect(capped.nextEscalationInTurns).toBeNull();
  });
});
