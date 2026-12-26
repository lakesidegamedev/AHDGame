import { describe, it, expect } from "vitest";
import {
  DEFAULT_BENEFITS_TIER,
  DEFAULT_SEVERANCE_WEEKS,
  DEFAULT_WORKWEEK_HOURS,
  evaluateBargainingPackage,
  interpolateMediationLevers,
  validateNonWageBargainingLevers,
} from "./bargainingPackage";

describe("multi-lever collective bargaining package rules", () => {
  it("evaluates baseline standard package neutrally", () => {
    const baseline = evaluateBargainingPackage({
      wageLevel: 1.0,
      pensionContributionRate: 0,
      benefitsTier: DEFAULT_BENEFITS_TIER,
      workweekHours: DEFAULT_WORKWEEK_HOURS,
      severanceWeeks: DEFAULT_SEVERANCE_WEEKS,
    });
    expect(baseline.laborCostMultiplier).toBe(1);
    expect(baseline.moraleDelta).toBe(0);
    expect(baseline.productivityMultiplier).toBe(1);
    expect(baseline.totalPackageValueIndex).toBe(1);
  });

  it("models honest trade-offs between wages, benefits, workweek hours, and severance", () => {
    const highBenefitsShortWeek = evaluateBargainingPackage({
      wageLevel: 1.02,
      pensionContributionRate: 0.04,
      benefitsTier: "comprehensive",
      workweekHours: 36,
      severanceWeeks: 8,
    });
    const bareBonesLongWeek = evaluateBargainingPackage({
      wageLevel: 1.08,
      pensionContributionRate: 0,
      benefitsTier: "basic",
      workweekHours: 46,
      severanceWeeks: 0,
    });

    expect(highBenefitsShortWeek.laborCostMultiplier).toBeGreaterThan(1.1);
    expect(highBenefitsShortWeek.moraleDelta).toBeGreaterThan(10);
    expect(highBenefitsShortWeek.productivityMultiplier).toBeGreaterThan(1.04);

    expect(bareBonesLongWeek.laborCostMultiplier).toBeLessThan(0.95);
    expect(bareBonesLongWeek.moraleDelta).toBeLessThan(-10);
    expect(bareBonesLongWeek.productivityMultiplier).toBeLessThan(0.95);

    // Stronger non-wage package with slightly lower wage still scores higher total package value
    expect(highBenefitsShortWeek.totalPackageValueIndex).toBeGreaterThan(
      bareBonesLongWeek.totalPackageValueIndex
    );
  });

  it("validates lever bounds and rejects out-of-range values", () => {
    expect(
      validateNonWageBargainingLevers({
        benefitsTier: "comprehensive",
        workweekHours: 36,
        severanceWeeks: 6,
      }).ok
    ).toBe(true);
    expect(validateNonWageBargainingLevers({ workweekHours: 20 }).ok).toBe(false);
    expect(validateNonWageBargainingLevers({ workweekHours: 55 }).ok).toBe(false);
    expect(validateNonWageBargainingLevers({ severanceWeeks: 20 }).ok).toBe(false);
  });

  it("interpolates non-wage levers honestly by union leverage during mediation", () => {
    const unionFavoring = interpolateMediationLevers(
      { benefitsTier: "comprehensive", workweekHours: 36, severanceWeeks: 10 },
      { benefitsTier: "basic", workweekHours: 44, severanceWeeks: 2 },
      0.7
    );
    expect(unionFavoring.benefitsTier).toBe("standard");
    expect(unionFavoring.workweekHours).toBe(38);
    expect(unionFavoring.severanceWeeks).toBe(8);

    const employerFavoring = interpolateMediationLevers(
      { benefitsTier: "comprehensive", workweekHours: 36, severanceWeeks: 10 },
      { benefitsTier: "basic", workweekHours: 44, severanceWeeks: 2 },
      0.2
    );
    expect(employerFavoring.benefitsTier).toBe("basic");
    expect(employerFavoring.workweekHours).toBe(42);
    expect(employerFavoring.severanceWeeks).toBe(4);
  });
});
