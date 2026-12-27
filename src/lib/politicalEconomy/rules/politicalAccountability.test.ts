import { describe, expect, it } from "vitest";
import {
  computeAppropriationsLapseSignal,
  computeShutdownApprovalModifier,
  computeTaxBurdenApprovalModifier,
} from "./politicalAccountability";

describe("politicalAccountability", () => {
  it("escalates shutdown approval penalties across consecutive turns up to -10", () => {
    expect(computeShutdownApprovalModifier({ supplyStatus: "funded", turnsInLapse: 4 })).toBeNull();
    expect(computeShutdownApprovalModifier({ supplyStatus: "shutdown", turnsInLapse: 1 })).toEqual({
      id: "appropriations_shutdown",
      label: "Government shutdown",
      effect: -5,
      category: "governance",
    });
    expect(
      computeShutdownApprovalModifier({ supplyStatus: "shutdown", turnsInLapse: 5 })?.effect
    ).toBe(-8);
    expect(
      computeShutdownApprovalModifier({ supplyStatus: "shutdown", turnsInLapse: 20 })?.effect
    ).toBe(-10);
  });

  it("escalates partial lapse penalties up to -4", () => {
    expect(
      computeShutdownApprovalModifier({ supplyStatus: "partial", turnsInLapse: 1 })?.effect
    ).toBe(-1.5);
    expect(
      computeShutdownApprovalModifier({ supplyStatus: "continuation", turnsInLapse: 20 })?.effect
    ).toBe(-4);
  });

  it("penalizes heavy household tax wedges and maps crisis lapse signals", () => {
    expect(
      computeTaxBurdenApprovalModifier({ effectiveHouseholdTaxRate: 0.2, salesTaxRatePct: 8 })
    ).toBeNull();
    expect(
      computeTaxBurdenApprovalModifier({ effectiveHouseholdTaxRate: 0.45, salesTaxRatePct: 16 })
        ?.effect
    ).toBeCloseTo(-7);
    expect(computeAppropriationsLapseSignal("funded")).toBe(0);
    expect(computeAppropriationsLapseSignal("partial")).toBe(0.5);
    expect(computeAppropriationsLapseSignal("shutdown")).toBe(1.5);
  });
});
