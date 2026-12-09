import { describe, expect, it } from "vitest";
import {
  computePriceStabilityApprovalModifier,
  PRICE_STABILITY_APPROVAL_MODIFIER_ID,
} from "./priceStabilityApproval";

describe("computePriceStabilityApprovalModifier", () => {
  it("returns null inside the target price-stability band", () => {
    expect(
      computePriceStabilityApprovalModifier({ inflationRate: 2.0, targetInflation: 2.0 })
    ).toBeNull();
    expect(
      computePriceStabilityApprovalModifier({ inflationRate: 0.5, targetInflation: 2.0 })
    ).toBeNull();
    expect(
      computePriceStabilityApprovalModifier({ inflationRate: 3.0, targetInflation: 2.0 })
    ).toBeNull();
  });

  it("penalizes high inflation smoothly up to -16 points", () => {
    const mod = computePriceStabilityApprovalModifier({ inflationRate: 8.0, targetInflation: 2.0 });
    expect(mod?.id).toBe(PRICE_STABILITY_APPROVAL_MODIFIER_ID);
    expect(mod?.effect).toBeCloseTo(-4.5, 1);
    expect(mod?.label).not.toMatch(/[—–]/);
    expect(mod?.detail).not.toMatch(/[—–]/);

    const capped = computePriceStabilityApprovalModifier({
      inflationRate: 30.0,
      targetInflation: 2.0,
    });
    expect(capped?.effect).toBe(-16);
  });

  it("penalizes deflation with a persistence kicker after 8 turns up to -13 points", () => {
    const fresh = computePriceStabilityApprovalModifier({
      inflationRate: -2.0,
      targetInflation: 2.0,
      offTargetInflationStreak: -4,
    });
    expect(fresh?.effect).toBe(-3);

    const persistent = computePriceStabilityApprovalModifier({
      inflationRate: -2.0,
      targetInflation: 2.0,
      offTargetInflationStreak: -15,
    });
    expect(persistent?.effect).toBe(-5);

    const capped = computePriceStabilityApprovalModifier({
      inflationRate: -8.0,
      targetInflation: 2.0,
      offTargetInflationStreak: -30,
    });
    expect(capped?.effect).toBe(-13);
  });
});
