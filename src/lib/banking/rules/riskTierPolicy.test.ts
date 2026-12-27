import { describe, expect, it } from "vitest";
import {
  DEFAULT_RISK_TIER_LENDING_POLICY,
  applyRiskTierTerms,
  classifyBorrowerCreditTier,
  normalizeRiskTierPolicy,
  validateRiskTierPolicy,
} from "./riskTierPolicy";

describe("riskTierPolicy", () => {
  it("classifies borrower credit tiers from credit flags", () => {
    expect(classifyBorrowerCreditTier(null)).toBe("clean");
    expect(
      classifyBorrowerCreditTier({ active: false, penaltyUntilTurn: null, defaultCount: 0 })
    ).toBe("clean");
    expect(
      classifyBorrowerCreditTier({ active: false, penaltyUntilTurn: null, defaultCount: 2 })
    ).toBe("priorDefault");
    expect(
      classifyBorrowerCreditTier({ active: true, penaltyUntilTurn: 600, defaultCount: 1 })
    ).toBe("activePenalty");
  });

  it("matches baseline neutral underwriting when unconfigured", () => {
    const applied = applyRiskTierTerms({
      baseRatePercent: 8.5,
      baseIncomeCap: 100_000,
      baseEquityCap: 200_000,
      tier: "priorDefault",
      policy: undefined,
    });
    expect(applied.terms).toEqual(DEFAULT_RISK_TIER_LENDING_POLICY.priorDefault);
    expect(applied.adjustedRatePercent).toBe(8.5);
    expect(applied.adjustedIncomeCap).toBe(100_000);
    expect(applied.adjustedEquityCap).toBe(200_000);
  });

  it("applies configured spread add-ons, coverage multipliers, and collateral caps by tier", () => {
    const policy = normalizeRiskTierPolicy({
      clean: { spreadAddOnPp: 0, minCoverageMultiplier: 1, collateralCapFactor: 1 },
      priorDefault: { spreadAddOnPp: 3.5, minCoverageMultiplier: 2, collateralCapFactor: 0.6 },
      activePenalty: { spreadAddOnPp: 8, minCoverageMultiplier: 3, collateralCapFactor: 0.4 },
    });

    const applied = applyRiskTierTerms({
      baseRatePercent: 7.25,
      baseIncomeCap: 100_000,
      baseEquityCap: 200_000,
      tier: "priorDefault",
      policy,
    });
    expect(applied.adjustedRatePercent).toBe(10.75);
    expect(applied.adjustedIncomeCap).toBe(50_000);
    expect(applied.adjustedEquityCap).toBe(120_000);
  });

  it("rejects out-of-range policy values", () => {
    expect(validateRiskTierPolicy({ priorDefault: { spreadAddOnPp: -1 } }).ok).toBe(false);
    expect(validateRiskTierPolicy({ priorDefault: { spreadAddOnPp: 30 } }).ok).toBe(false);
    expect(validateRiskTierPolicy({ priorDefault: { minCoverageMultiplier: 0.5 } }).ok).toBe(false);
    expect(validateRiskTierPolicy({ priorDefault: { collateralCapFactor: 1.2 } }).ok).toBe(false);
    expect(
      validateRiskTierPolicy({
        clean: { spreadAddOnPp: 0.5, minCoverageMultiplier: 1.2, collateralCapFactor: 0.9 },
      }).ok
    ).toBe(true);
  });
});
