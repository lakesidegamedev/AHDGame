import { describe, expect, it } from "vitest";
import {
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
});
