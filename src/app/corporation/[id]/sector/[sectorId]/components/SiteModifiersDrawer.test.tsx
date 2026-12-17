/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import SiteModifiersDrawer from "./SiteModifiersDrawer";
import type { Margins, PlantsData } from "../types";

const margins = {
  base: 20,
  unemploymentModifier: -0.5,
  gridReliabilityModifier: 0.4,
  corruptionModifier: 0.05,
  workforceSkillModifier: 0.25,
  crimeRateModifier: 0.29,
  broadbandModifier: 0.4,
  roadConditionModifier: -0.44,
  carbonEmissionsModifier: 0.15,
  costOfLivingModifier: -0.75,
  commodityModifier: 0,
  homeLocationModifier: 2.5,
  stateSectorSpecializationModifier: 0,
  sectorTypeMatchModifier: -7.5,
  soeEfficiencyModifier: 0,
  sprawlModifier: 0,
  inflationModifier: 0,
  debtToGdpModifier: 0,
  deficitToGdpModifier: 0,
  typeSwitchModifier: 0,
  strategyTransitionModifier: 0,
  foreignTariffModifier: 0,
  domesticTariffMalus: 0,
  subsidyModifier: 15,
  dominanceMarginPenalty: 0,
  dominanceRegulatoryBurdenPp: 0,
  sustainedNegativeProductionPenalty: 0,
  stateMetricsModifier: 5.3,
  stateMetricContributions: [
    {
      category: "infrastructure",
      metricId: "gridReliability",
      label: "Power grid",
      rawValue: 92,
      modifier: 0.4,
      channel: "gridReliability",
      rationale: "Reliable grid",
    },
  ],
  effective: 76.4,
  unemploymentRate: 2.6,
  gridReliability: 92,
  corruptionIndex: 15,
  workforceSkill: 80,
  crimeRate: 20,
  broadbandAccess: 95,
  roadCondition: 65,
  carbonEmissions: 40,
  costOfLiving: 132,
  inflationRate: 2,
  debtToGdpRatio: 80,
  deficitToGdpPct: 3,
} as unknown as Margins;

const pnl = {
  revenueAnchor: 234_000,
  salesRevenueAnchor: 240_000,
  revenueEffects: [
    { key: "sectorTypeMatch", label: "Sector fit for your company", anchor: -18_000 },
    { key: "home", label: "Home location", anchor: 24_000 },
    { key: "monopoly", label: "Monopoly charge", anchor: -12_000 },
  ],
  subsidyReceivedAnchor: 48_000,
  inputsAnchor: 0,
  labourAnchor: 0,
  upkeepAnchor: 0,
  complianceAnchor: 0,
  otherOperatingAnchor: 0,
  otherBreakdown: {
    overheadAnchor: 0,
    inventoryCarryAnchor: 0,
    eventsAnchor: 0,
    remainderAnchor: 0,
    dominanceCostAnchor: 24_000,
    managementOverheadAnchor: 12_000,
  },
  growthAndBuildAnchor: 0,
  profitAnchor: 198_000,
  financialEventsAnchor: 0,
  avgSalePriceAnchor: 100,
  profitPerUnitAnchor: 80,
} as unknown as PlantsData["pnl"];

describe("SiteModifiersDrawer", () => {
  it("stays collapsed by default and expands to show all 3 modifier channels reconciled to the period", () => {
    render(
      <SiteModifiersDrawer
        margins={margins}
        pnl={pnl}
        period="turn"
        formatAnchor={(n) => `$${Math.round(n)}`}
        stateName="California"
      />
    );

    const toggle = screen.getByRole("button", { name: /Site modifiers & local conditions/i });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Summary chips visible while collapsed (turn = daily / 24: surcharges = (24k+12k)/24 = $1500/turn).
    expect(toggle.textContent).toContain("Output 1.05×");
    expect(toggle.textContent).toContain("Rev -2.5%");
    expect(toggle.textContent).toContain("Surcharges $1500/turn");
    expect(screen.queryByText("Output productivity")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Output productivity")).toBeTruthy();
    expect(screen.getByText("State conditions (California)")).toBeTruthy();
    expect(screen.getByText("Revenue adjustments")).toBeTruthy();
    expect(screen.queryByText("Sector type match")).toBeNull();
    expect(screen.getByText("Sector fit for your company")).toBeTruthy();
    expect(screen.getByText("Home location")).toBeTruthy();
    expect(screen.getByText("Government subsidy (separate)")).toBeTruthy();
    expect(screen.getByText("Cost surcharges")).toBeTruthy();
    expect(screen.getByText("State dominance surcharge")).toBeTruthy();
    expect(screen.getByText("Management overhead")).toBeTruthy();
  });
});
