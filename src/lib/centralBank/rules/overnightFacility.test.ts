import { describe, expect, it } from "vitest";
import {
  computeOvernightRepoMacroEffect,
  computeOvernightRepoStep,
  ON_RRP_MAX_DRAIN_SHARE,
  validateOvernightRepoSettings,
} from "./overnightFacility";

describe("overnightFacility (ON RRP)", () => {
  it("validates ON RRP rate bounds against prime rate", () => {
    expect(validateOvernightRepoSettings({ ratePercent: 4.0, primeRate: 4.25 }).ok).toBe(true);
    expect(validateOvernightRepoSettings({ ratePercent: 5.0, primeRate: 4.25 }).ok).toBe(false);
    expect(validateOvernightRepoSettings({ ratePercent: null, primeRate: 4.25 }).ok).toBe(true);
  });

  it("drains externalBroadMoney into sterilized ON RRP while conserving principal", () => {
    const step = computeOvernightRepoStep({
      overnightRepoRate: 4.0,
      overnightRepoTargetDrain: 2_000_000,
      primeRate: 4.25,
      inflationRate: 3.0,
      currentBalance: 0,
      externalBroadMoney: 10_000_000,
    });

    expect(step.sterilizationDelta).toBeGreaterThan(0);
    expect(step.nextBalance).toBe(step.sterilizationDelta);
    // Principal is strictly conserved before interest: nextBalance + (ext - sterilizationDelta) == ext
    expect(step.nextBalance + (10_000_000 - step.sterilizationDelta)).toBeCloseTo(10_000_000, 2);
    expect(step.nextBalance).toBeLessThanOrEqual(2_000_000);
    expect(step.equilibriumBalance).toBe(2_000_000);
    expect(step.interestPaid).toBeGreaterThan(0);
    expect(step.externalBroadMoneyDelta).toBeCloseTo(
      -step.sterilizationDelta + step.interestPaid,
      2
    );
  });

  it("caps sterilization at ON_RRP_MAX_DRAIN_SHARE of combined pool", () => {
    const step = computeOvernightRepoStep({
      overnightRepoRate: 4.25,
      overnightRepoTargetDrain: 9_000_000,
      primeRate: 4.25,
      inflationRate: 2.0,
      currentBalance: 0,
      externalBroadMoney: 10_000_000,
    });
    expect(step.maxDrainCap).toBeCloseTo(10_000_000 * ON_RRP_MAX_DRAIN_SHARE, 2);
    expect(step.equilibriumBalance).toBeLessThanOrEqual(step.maxDrainCap);
  });

  it("unwinds sterilized balance back into M2 when facility is deactivated", () => {
    const step = computeOvernightRepoStep({
      overnightRepoRate: null,
      overnightRepoTargetDrain: 0,
      primeRate: 4.25,
      inflationRate: 2.5,
      currentBalance: 1_000_000,
      externalBroadMoney: 9_000_000,
    });
    expect(step.sterilizationDelta).toBeLessThan(0);
    expect(step.nextBalance).toBeLessThan(1_000_000);
    expect(step.interestPaid).toBe(0);
    expect(step.externalBroadMoneyDelta).toBeCloseTo(-step.sterilizationDelta, 2);
    expect(step.nextBalance + 9_000_000 + step.externalBroadMoneyDelta).toBeCloseTo(10_000_000, 2);
  });

  it("computes bounded direct CPI tightening pressure from active ON RRP share and returns to 0 on unwind", () => {
    expect(computeOvernightRepoMacroEffect(0, 10_000_000)).toEqual({
      sterilizedShare: 0,
      inflationPressurePp: 0,
    });
    expect(computeOvernightRepoMacroEffect(null, 10_000_000)).toEqual({
      sterilizedShare: 0,
      inflationPressurePp: 0,
    });

    // At the 35% cap (3.5M sterilized + 6.5M external), applies the full -2.50 pp drag.
    const atCap = computeOvernightRepoMacroEffect(3_500_000, 6_500_000);
    expect(atCap.sterilizedShare).toBeCloseTo(ON_RRP_MAX_DRAIN_SHARE, 4);
    expect(atCap.inflationPressurePp).toBe(-2.5);

    // At half cap (17.5% sterilized), applies half the drag (-1.25 pp).
    const halfCap = computeOvernightRepoMacroEffect(1_750_000, 8_250_000);
    expect(halfCap.inflationPressurePp).toBeCloseTo(-1.25, 2);

    // Above cap stays clamped at -2.50 pp.
    const aboveCap = computeOvernightRepoMacroEffect(5_000_000, 5_000_000);
    expect(aboveCap.inflationPressurePp).toBe(-2.5);
  });
});
