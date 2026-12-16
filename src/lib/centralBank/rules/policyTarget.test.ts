import { describe, expect, it } from "vitest";
import {
  computeToolkitPolicyPressurePp,
  forwardGuidanceInflationShiftPp,
  resolveEffectiveInflationTarget,
  targetChangeScrutinyPenalty,
  validateInflationTarget,
} from "./policyTarget";

describe("policyTarget and forward guidance", () => {
  it("validates inflation target range and quarter-point increments", () => {
    expect(validateInflationTarget(2.5).ok).toBe(true);
    expect(validateInflationTarget(null).ok).toBe(true);
    expect(validateInflationTarget(0.25).ok).toBe(false);
    expect(validateInflationTarget(9.0).ok).toBe(false);
    expect(validateInflationTarget(2.1).ok).toBe(false);
  });

  it("penalizes raising inflation target above baseline but not lowering it", () => {
    expect(targetChangeScrutinyPenalty(2.0, 4.0, 2.0)).toBe(10);
    expect(targetChangeScrutinyPenalty(4.0, 2.0, 2.0)).toBe(0);
    expect(targetChangeScrutinyPenalty(1.5, 2.0, 2.0)).toBe(0);
    expect(resolveEffectiveInflationTarget(2.0, 3.0)).toBe(3.0);
    expect(resolveEffectiveInflationTarget(2.0, null)).toBe(2.0);
  });

  it("preserves legacy basePolicyStancePressure identically when toolkit levers are unset", () => {
    expect(
      computeToolkitPolicyPressurePp({
        basePolicyStancePressure: 0.4,
        primeRate: 4.25,
        credibilityMultiplier: 1,
      })
    ).toBe(0.4);
  });

  it("combines reserve requirement tightening, IORB, and credible hawkish guidance cleanly", () => {
    const combined = computeToolkitPolicyPressurePp({
      basePolicyStancePressure: 0,
      bankReserveRequirement: 0.2,
      baselineReserveRequirement: 0.1,
      iorbRate: 4.0,
      primeRate: 4.25,
      forwardGuidance: "hawkish",
      credibilityMultiplier: 1.0,
    });
    // Reserve (+10pp): -0.60, IORB (4%): -0.24, Hawkish guidance: -0.35 => -1.19 pp
    expect(combined).toBeCloseTo(-1.19, 2);
    expect(forwardGuidanceInflationShiftPp("hawkish", 0.5)).toBeCloseTo(-0.17, 2);

    // Adding active ON RRP at 17.5% share adds -1.25 pp, returning cleanly when unwound to 0.
    const withOnRrp = computeToolkitPolicyPressurePp({
      basePolicyStancePressure: 0,
      bankReserveRequirement: 0.2,
      baselineReserveRequirement: 0.1,
      iorbRate: 4.0,
      overnightRepoBalance: 1_750_000,
      externalBroadMoney: 8_250_000,
      primeRate: 4.25,
      forwardGuidance: "hawkish",
      credibilityMultiplier: 1.0,
    });
    expect(withOnRrp).toBeCloseTo(-2.44, 2);

    const unwound = computeToolkitPolicyPressurePp({
      basePolicyStancePressure: 0,
      bankReserveRequirement: 0.2,
      baselineReserveRequirement: 0.1,
      iorbRate: 4.0,
      overnightRepoBalance: 0,
      externalBroadMoney: 10_000_000,
      primeRate: 4.25,
      forwardGuidance: "hawkish",
      credibilityMultiplier: 1.0,
    });
    expect(unwound).toBeCloseTo(-1.19, 2);
  });
});
