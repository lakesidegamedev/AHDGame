import { describe, expect, it } from "vitest";
import {
  ALIGNMENT_RESIGNATION_THRESHOLD,
  DEFAULT_CEO_ALIGNMENT,
  MAX_ALIGNMENT_FRICTION_OVERHEAD_PP,
  archetypeMandateFit,
  boardConfidenceVoteEffect,
  ceoAlignmentEffects,
  clampKpiTargetValue,
  defaultKpiForObjective,
  effectiveSubsidiaryGovernanceGrade,
  evaluateMandateKpi,
  governanceHireTerms,
  kpiTargetBounds,
  stepCeoAlignment,
} from "./subsidiaryGovernance";
import { applyCeoKpiOutcome, applyCeoSample } from "@/lib/nppAutonomy/v6/rules/ceoTrackRecord";

describe("archetypeMandateFit & stepCeoAlignment", () => {
  it("matches archetypes to aligned and clashing objectives", () => {
    expect(archetypeMandateFit("innovator", "expansion", true)).toBe("aligned");
    expect(archetypeMandateFit("aggressive", "profit", false)).toBe("clash");
    expect(archetypeMandateFit("costCutter", "profit", false)).toBe("aligned");
    expect(archetypeMandateFit("costCutter", "expansion", true)).toBe("clash");
    expect(archetypeMandateFit("cautious", "stability", false)).toBe("aligned");
    expect(archetypeMandateFit("cautious", "expansion", true)).toBe("clash");
  });

  it("raises alignment for aligned incentive mandates and lowers it under clashing austerity micromanagement", () => {
    const up = stepCeoAlignment({
      current: DEFAULT_CEO_ALIGNMENT,
      fit: "aligned",
      compensationTier: "incentive",
      lockedGateCount: 0,
      ceoLevel: 7,
    });
    const down = stepCeoAlignment({
      current: DEFAULT_CEO_ALIGNMENT,
      fit: "clash",
      compensationTier: "austerity",
      lockedGateCount: 5,
      ceoLevel: 7,
    });
    expect(up).toBe(75);
    expect(down).toBe(62);
  });
});

describe("ceoAlignmentEffects", () => {
  it("grants faster cadence, faster leveling, and softer pay demands when aligned on incentive tier", () => {
    const high = ceoAlignmentEffects(85, "incentive");
    expect(high.band).toBe("aligned");
    expect(high.competenceScale).toBe(1);
    expect(high.strategyCadenceDelta).toBe(-2);
    expect(high.frictionOverheadPp).toBe(0);
    expect(high.trackRecordMult).toBe(1.5);
    expect(high.payDemandMult).toBe(0.9);
    expect(high.resignationRisk).toBe(false);
  });

  it("imposes administrative overhead friction, slower cadence, and walkout risk when alignment collapses", () => {
    const low = ceoAlignmentEffects(10, "austerity");
    expect(low.band).toBe("friction");
    expect(low.competenceScale).toBeLessThan(0.8);
    expect(low.strategyCadenceDelta).toBe(4);
    expect(low.frictionOverheadPp).toBeGreaterThan(1);
    expect(low.frictionOverheadPp).toBeLessThanOrEqual(MAX_ALIGNMENT_FRICTION_OVERHEAD_PP);
    expect(low.payDemandMult).toBe(1.15);
    expect(low.resignationRisk).toBe(true);
    expect(10).toBeLessThan(ALIGNMENT_RESIGNATION_THRESHOLD);
  });
});

describe("governance grade & elite executive hiring terms", () => {
  it("rewards seated boards and met KPIs, penalizes scandals and missed KPIs", () => {
    expect(
      effectiveSubsidiaryGovernanceGrade({
        storedRating: "B",
        boardSeatsFilled: 3,
        boardSeatTotal: 5,
        boardReputation: 70,
        kpisMet: 2,
      })
    ).toBe("A");
    expect(
      effectiveSubsidiaryGovernanceGrade({
        storedRating: "D",
        boardScandals: 2,
        kpisMissed: 3,
      })
    ).toBe("F");
  });

  it("gates L8+ recruitment on weak governance while keeping L1-L7 open", () => {
    expect(governanceHireTerms("A", 9)).toEqual({
      eligible: true,
      riskPremiumMult: 1.0,
      tier: "preferred",
    });
    expect(governanceHireTerms("D", 9)).toEqual({
      eligible: true,
      riskPremiumMult: 1.25,
      tier: "premium",
    });
    expect(governanceHireTerms("F", 8).eligible).toBe(false);
    expect(governanceHireTerms("F", 6).eligible).toBe(true);
  });
});

describe("Mandate KPI evaluation & track-record progression", () => {
  it("awards promotion turns, alignment, and profit-capped incentive bonus when KPI is met", () => {
    const kpi = defaultKpiForObjective("profit", 10, { plantCount: 4, marginPct: 14 }, "kpi-1");
    const res = evaluateMandateKpi(
      kpi,
      {
        trailingMarginPct: 18.2,
        currentPlantCount: 4,
        dividendRatePct: 20,
        debtRatioPct: 10,
        trailingProfitLocal: 200_000,
        excessCashLocal: 1_000_000,
        compensationTier: "incentive",
      },
      34
    );
    expect(res.outcome.status).toBe("met");
    expect(res.outcome.bonusPaidLocal).toBe(6_000);
    expect(res.turnsBonus).toBe(24);
    expect(res.alignmentDelta).toBe(12);
    expect(res.freezePayDemandUntilTurn).toBeUndefined();

    const updated = applyCeoKpiOutcome(
      { turns: 120, relMarginPp: 3, lastTurn: 24, kpisMet: 1 },
      {
        status: "met",
        turnsBonus: res.turnsBonus,
        relMarginSamplePp: res.relMarginSamplePp,
      },
      34
    );
    expect(updated.turns).toBe(144);
    expect(updated.kpisMet).toBe(2);
  });

  it("freezes pay demand, penalizes track record, and opens for-cause window when KPI is missed", () => {
    const kpi = defaultKpiForObjective("expansion", 10, { plantCount: 5 }, "kpi-2");
    const res = evaluateMandateKpi(
      kpi,
      {
        trailingMarginPct: 8,
        currentPlantCount: 5,
        dividendRatePct: 0,
        debtRatioPct: 20,
        trailingProfitLocal: 50_000,
        excessCashLocal: 100_000,
        compensationTier: "incentive",
      },
      58
    );
    expect(res.outcome.status).toBe("missed");
    expect(res.outcome.actualValue).toBe(0);
    expect(res.outcome.bonusPaidLocal).toBeUndefined();
    expect(res.freezePayDemandUntilTurn).toBe(82);
    expect(res.forCauseRemovalUntilTurn).toBe(82);
    expect(res.alignmentDelta).toBe(-10);

    const updated = applyCeoKpiOutcome(
      { turns: 120, relMarginPp: 5, lastTurn: 48, kpisMet: 1 },
      { status: "missed", turnsBonus: 0, relMarginSamplePp: res.relMarginSamplePp },
      58
    );
    expect(updated.kpisMissed).toBe(1);
    expect(updated.relMarginPp).toBeLessThan(5);
  });

  it("scales daily track-record speed with incentive tier and preserves KPI counts", () => {
    const next = applyCeoSample(
      { turns: 48, relMarginPp: 4, lastTurn: 48, kpisMet: 2, kpisMissed: 0 },
      6,
      72,
      1.5
    );
    expect(next.turns).toBe(48 + 36);
    expect(next.kpisMet).toBe(2);
  });

  it("maps board confidence votes to alignment and for-cause removal", () => {
    expect(boardConfidenceVoteEffect(true, 50)).toEqual({ alignmentDelta: 10 });
    expect(boardConfidenceVoteEffect(false, 50)).toEqual({
      alignmentDelta: -20,
      forCauseRemovalUntilTurn: 74,
    });
  });

  it("clamps KPI target values to valid per-kind bounds", () => {
    expect(kpiTargetBounds("margin")).toEqual({ min: 0, max: 100 });
    expect(kpiTargetBounds("dividends")).toEqual({ min: 0, max: 100 });
    expect(kpiTargetBounds("stability")).toEqual({ min: 0, max: 300 });
    expect(kpiTargetBounds("growth")).toEqual({ min: 1, max: 500 });
    expect(clampKpiTargetValue("margin", 500)).toBe(100);
    expect(clampKpiTargetValue("dividends", 150)).toBe(100);
    expect(clampKpiTargetValue("stability", 400)).toBe(300);
    expect(clampKpiTargetValue("growth", 0)).toBe(1);

    const legacyEval = evaluateMandateKpi(
      {
        id: "legacy-margin",
        kind: "margin",
        targetValue: 500,
        baselineValue: 0,
        startTurn: 10,
        endTurn: 34,
      },
      {
        trailingMarginPct: 100,
        currentPlantCount: 1,
        dividendRatePct: 0,
        debtRatioPct: 0,
        trailingProfitLocal: 100_000,
        excessCashLocal: 100_000,
      },
      34
    );
    expect(legacyEval.outcome.targetValue).toBe(100);
    expect(legacyEval.outcome.status).toBe("met");
  });
});
