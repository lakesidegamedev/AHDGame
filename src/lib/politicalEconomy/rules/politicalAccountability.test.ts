import { describe, expect, it } from "vitest";
import { computeShutdownApprovalModifier } from "./politicalAccountability";

describe("politicalAccountability", () => {
  it("escalates shutdown approval penalties across consecutive turns up to -10", () => {
    expect(computeShutdownApprovalModifier({ supplyStatus: "funded", turnsInLapse: 4 })).toBeNull();
    expect(computeShutdownApprovalModifier({ supplyStatus: "shutdown", turnsInLapse: 1 })).toEqual({
      id: "appropriations_shutdown",
      label: "Government shutdown",
      effect: -5,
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
      computeShutdownApprovalModifier({ supplyStatus: "partial", turnsInLapse: 20 })?.effect
    ).toBe(-4);
  });

  it("costs nothing while a stopgap or carried-forward budget keeps services paid", () => {
    for (const supplyStatus of ["continuation", "transition", "opening", undefined])
      expect(computeShutdownApprovalModifier({ supplyStatus, turnsInLapse: 20 })).toBeNull();
  });
});
