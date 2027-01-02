import { v2EnactmentApproval } from "@/lib/resetLegislation/rules/voterReactions";
import { describe, expect, it } from "vitest";
import type { ResetLawProvision } from "@/lib/db/types/legislation";
import { resolveResetLawProvision } from "./resetLaw";

describe("resolveResetLawProvision", () => {
  const provision = {
    type: "reset_law",
    familyId: "L16",
    scope: "national",
    choice: "far_left",
    reviewedOption: {
      familyId: "L16",
      country: "US",
      scope: "national",
      choice: "far_left",
      effectiveFromYear: 1991,
      legalAuthorityId: "US:national:L16",
      fundingAccountId: "us_health",
      serviceDelivererId: "us_health",
      annualAllocation: 125_000_000,
      accruedTransitionLiability: 4_000_000,
      supersedesSourceIds: [],
      review: { legal: "approved", fiscal: "approved", outcome: "approved" },
    },
    titleSnapshot: "Universal Care Guarantee",
    descriptionSnapshot: "Extend public coverage broadly.",
    currentLawSnapshot: "Medicare and Medicaid",
    currentLawDescriptionSnapshot: "Existing coverage components.",
    currentChoiceSnapshot: "center_right",
    currentAnnualAllocationSnapshot: 95_000_000,
    annualAllocationDeltaSnapshot: 30_000_000,
    overseeingSeatIdSnapshot: "secretary_of_health",
    overseeingAgencyIdSnapshot: "us_health",
    primaryMetricEffectsSnapshot: [
      { metricId: "16", favorableNormalizedPoints: 0.91 },
      { metricId: "17", favorableNormalizedPoints: 0.91 },
      { metricId: "19", favorableNormalizedPoints: 0.91 },
    ],
    balanceBasis: "game-calibrated-provisional",
  } as ResetLawProvision;

  it("uses the enacted rules for the displayed demographic reaction", () => {
    expect(resolveResetLawProvision(provision).bucketApprovals).toEqual(
      v2EnactmentApproval([provision], provision.reviewedOption.country)
    );
  });

  it("exposes every snapshotted metric and the proposal-time budget comparison", () => {
    expect(resolveResetLawProvision(provision)).toMatchObject({
      legislationTypeName: "Effective health coverage",
      effectDirection: -1,
      directionLabel: "Left",
      economic: -5,
      metricEffects: [
        { metric: "Effective health coverage", favorableNormalizedDelta: 0.42 },
        { metric: "Care affordability", favorableNormalizedDelta: 0.42 },
        { metric: "Preventable mortality", favorableNormalizedDelta: 0.42 },
      ],
      fiscal: {
        currencyCode: "USD",
        current: { cost: 95_000_000, revenue: 0, net: -95_000_000 },
        proposed: { cost: 125_000_000, revenue: 0, net: -125_000_000 },
        netDelta: -30_000_000,
        transitionCost: 4_000_000,
      },
    });
  });

  it("compares live proposed against live current when retuned and attaches lever notes for national levers", () => {
    const retuned = resolveResetLawProvision({
      ...provision,
      primaryMetricEffectsSnapshot: [
        { metricId: "16", favorableNormalizedPoints: 0.1 },
        { metricId: "17", favorableNormalizedPoints: 0.1 },
        { metricId: "19", favorableNormalizedPoints: 0.1 },
      ],
    });
    expect(retuned.metricEffects).toEqual([
      { metric: "Effective health coverage", favorableNormalizedDelta: 0.42 },
      { metric: "Care affordability", favorableNormalizedDelta: 0.42 },
      { metric: "Preventable mortality", favorableNormalizedDelta: 0.42 },
    ]);

    const customs = resolveResetLawProvision({
      ...provision,
      familyId: "L07",
      choice: "far_right",
      currentChoiceSnapshot: "center",
      reviewedOption: { ...provision.reviewedOption, familyId: "L07", choice: "far_right" },
    });
    expect(customs.effectDirection).toBe(1);
    expect(customs.directionLabel).toBe("Right");
    expect(customs.leverNote).toBe(
      "Shipping cost on imports: 20% lower than now, within 12 turns."
    );
  });

  it.each(["national", "regional"] as const)("exposes both privacy leans on %s bills", (scope) => {
    const display = resolveResetLawProvision({
      ...provision,
      familyId: "L46",
      scope,
      choice: "far_right",
      reviewedOption: { ...provision.reviewedOption, familyId: "L46", scope, choice: "far_right" },
    });
    expect(display).toMatchObject({ economic: 1.5, social: -2.5 });
  });

  it("preserves retained annual claims independently of the new program allocation", () => {
    const display = resolveResetLawProvision({
      ...provision,
      annualAllocationDeltaSnapshot: 40_000_000,
    });
    expect(display.fiscal?.proposed?.cost).toBe(135_000_000);
    expect(display.fiscal?.netDelta).toBe(-40_000_000);
  });

  it("keeps regional currency and distinguishes unknown metric profiles from zero effects", () => {
    const display = resolveResetLawProvision({
      ...provision,
      familyId: "unknown-family",
      scope: "regional",
      reviewedOption: { ...provision.reviewedOption, country: "UK", scope: "regional" },
    });
    expect(display.fiscal?.currencyCode).toBe("GBP");
    expect(display.fiscal?.current?.cost).toBe(95_000_000);
    expect(display.metricEffects).toEqual([]);
  });
});
