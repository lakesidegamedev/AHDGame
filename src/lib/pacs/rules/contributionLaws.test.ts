import { describe, it, expect } from "vitest";
import {
  DEFAULT_PAC_CONTRIBUTION_LAW,
  computeQuickFillContributionAmount,
  describePacContributionLawProvision,
  resolvePacContributionLaw,
  validatePacContributionLawProvision,
} from "./contributionLaws";

describe("PAC contribution law rules", () => {
  it("falls back to sensible defaults and applies country-scoped enacted overrides", () => {
    expect(resolvePacContributionLaw("US", null)).toEqual(DEFAULT_PAC_CONTRIBUTION_LAW);

    const resolved = resolvePacContributionLaw("UK", {
      UK: {
        minContributionAnchor: 500,
        maxContributionAnchor: 25_000,
        perCycleContributionCapAnchor: 100_000,
        allowCorporatePacContributions: false,
      },
      US: {
        allowPersonalPacContributions: false,
      },
    });

    expect(resolved.minContributionAnchor).toBe(500);
    expect(resolved.maxContributionAnchor).toBe(25_000);
    expect(resolved.perCycleContributionCapAnchor).toBe(100_000);
    expect(resolved.allowCorporatePacContributions).toBe(false);
    expect(resolved.allowPersonalPacContributions).toBe(true);
    expect(resolved.allowCampaignFundPacContributions).toBe(true);
  });

  it("clamps maxContributionAnchor and minContributionAnchor down when perCycleContributionCapAnchor is lower", () => {
    const lowerThanDefaultMax = resolvePacContributionLaw("US", {
      US: {
        perCycleContributionCapAnchor: 50_000,
      },
    });
    expect(lowerThanDefaultMax.perCycleContributionCapAnchor).toBe(50_000);
    expect(lowerThanDefaultMax.maxContributionAnchor).toBe(50_000);
    expect(lowerThanDefaultMax.minContributionAnchor).toBe(100);

    const lowerThanMin = resolvePacContributionLaw("US", {
      US: {
        minContributionAnchor: 500,
        perCycleContributionCapAnchor: 200,
      },
    });
    expect(lowerThanMin.perCycleContributionCapAnchor).toBe(200);
    expect(lowerThanMin.maxContributionAnchor).toBe(200);
    expect(lowerThanMin.minContributionAnchor).toBe(200);
  });

  it("validates bill provisions and rejects contradictory or empty bounds", () => {
    expect(validatePacContributionLawProvision({ type: "pac_contribution_law" }, "social").ok).toBe(
      false
    );
    expect(
      validatePacContributionLawProvision(
        { type: "pac_contribution_law", minContributionAnchor: 5000, maxContributionAnchor: 1000 },
        "social"
      ).ok
    ).toBe(false);
    expect(
      validatePacContributionLawProvision(
        {
          type: "pac_contribution_law",
          maxContributionAnchor: 50_000,
          perCycleContributionCapAnchor: 20_000,
        },
        "economy"
      ).ok
    ).toBe(false);
    expect(
      validatePacContributionLawProvision(
        { type: "pac_contribution_law", allowCorporatePacContributions: false },
        "defense"
      ).ok
    ).toBe(false);

    const valid = validatePacContributionLawProvision(
      {
        type: "pac_contribution_law",
        minContributionAnchor: 200,
        maxContributionAnchor: 100_000,
        perCycleContributionCapAnchor: 300_000,
        allowCorporatePacContributions: false,
        allowPersonalPacContributions: true,
      },
      "social"
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(describePacContributionLawProvision(valid.provision)).toContain(
        "corporate giving banned"
      );
      expect(describePacContributionLawProvision(valid.provision)).toContain(
        "personal giving allowed"
      );
    }
  });

  it("computes quick-fill amounts bounded by balance, single cap, and remaining cycle cap", () => {
    expect(
      computeQuickFillContributionAmount({
        fraction: 1,
        minLegal: 100,
        maxLegal: 250_000,
        availableBalance: 500_000,
        remainingCycleCap: 120_000,
      })
    ).toBe(120_000);

    expect(
      computeQuickFillContributionAmount({
        fraction: 0.5,
        minLegal: 100,
        maxLegal: 250_000,
        availableBalance: 80_000,
        remainingCycleCap: null,
      })
    ).toBe(40_000);

    expect(
      computeQuickFillContributionAmount({
        fraction: 0.25,
        minLegal: 100,
        maxLegal: 250_000,
        availableBalance: 200,
        remainingCycleCap: null,
      })
    ).toBe(100);
  });

  it("validates, resolves, and describes revolving-door coolingOffTurns", () => {
    expect(
      validatePacContributionLawProvision(
        { type: "pac_contribution_law", coolingOffTurns: -1 },
        "social"
      ).ok
    ).toBe(false);
    expect(
      validatePacContributionLawProvision(
        { type: "pac_contribution_law", coolingOffTurns: 97 },
        "social"
      ).ok
    ).toBe(false);
    expect(
      validatePacContributionLawProvision(
        { type: "pac_contribution_law", coolingOffTurns: 12.5 },
        "social"
      ).ok
    ).toBe(false);

    const withCooling = validatePacContributionLawProvision(
      { type: "pac_contribution_law", coolingOffTurns: 24 },
      "social"
    );
    expect(withCooling.ok).toBe(true);
    if (withCooling.ok) {
      expect(withCooling.provision.coolingOffTurns).toBe(24);
      expect(describePacContributionLawProvision(withCooling.provision)).toContain(
        "cooling-off 24 turns after leaving office"
      );
    }

    const withNone = validatePacContributionLawProvision(
      { type: "pac_contribution_law", coolingOffTurns: null },
      "social"
    );
    expect(withNone.ok).toBe(true);
    if (withNone.ok) {
      expect(describePacContributionLawProvision(withNone.provision)).toContain(
        "no cooling-off period"
      );
    }

    const resolved = resolvePacContributionLaw("US", { US: { coolingOffTurns: 18 } });
    expect(resolved.coolingOffTurns).toBe(18);
    expect(resolvePacContributionLaw("US", { US: { coolingOffTurns: 0 } }).coolingOffTurns).toBe(0);
    expect(
      resolvePacContributionLaw("US", { US: { coolingOffTurns: null } }).coolingOffTurns
    ).toBeNull();
  });
});
