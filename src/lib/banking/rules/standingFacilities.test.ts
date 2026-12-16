import { describe, expect, it } from "vitest";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  computeIorbMacroTighteningPp,
  computeIorbTurnPayout,
  effectiveDiscountWindowRate,
  resolveIorbRatePercent,
  validateStandingFacilityUpdate,
} from "./standingFacilities";

describe("standingFacilities", () => {
  it("computes per-turn IORB payout accurately and caps IORB at prime", () => {
    expect(resolveIorbRatePercent(5.0, 4.25)).toBe(4.25);
    expect(resolveIorbRatePercent(3.5, 4.25)).toBe(3.5);
    expect(resolveIorbRatePercent(null, 4.25)).toBe(0);

    const payout = computeIorbTurnPayout(4_800_000, 4.0);
    expect(payout).toBeCloseTo((4_800_000 * 0.04) / TURNS_PER_YEAR, 2);
    expect(computeIorbMacroTighteningPp(4.0, 4.25)).toBeLessThan(0);
  });

  it("resolves dynamic discount window rate with fallback and clamp", () => {
    expect(effectiveDiscountWindowRate(4.25, null)).toBe(7.25);
    expect(effectiveDiscountWindowRate(4.25, 1.0)).toBe(5.25);
    expect(effectiveDiscountWindowRate(4.25, 6.0)).toBe(10.25);
  });

  it("validates IORB, discount spread, and Reg Q corridor bounds", () => {
    expect(
      validateStandingFacilityUpdate({
        primeRate: 4.25,
        iorbRate: 3.75,
        discountWindowSpreadPp: 2.0,
        regQDepositCorridor: { minOffset: -4, maxOffset: 0.5 },
        regQLendingCorridor: { minOffset: 0.25, maxOffset: 8 },
      }).ok
    ).toBe(true);

    expect(
      validateStandingFacilityUpdate({
        primeRate: 4.25,
        iorbRate: 5.0,
      }).ok
    ).toBe(false);

    expect(
      validateStandingFacilityUpdate({
        primeRate: 4.25,
        regQDepositCorridor: { minOffset: 1, maxOffset: 0.5 },
      }).ok
    ).toBe(false);
  });
});
