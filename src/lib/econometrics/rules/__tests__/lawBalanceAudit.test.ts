import { describe, expect, it } from "vitest";
import { computeEraIncomeBandIndex, runPoliticalLawRoiAudit } from "../catalogAudit";
import { testHypothesis, type PanelRow } from "../hypothesisEngine";
import { classifyLawStepFlags, classifySpendingStepFlags } from "../redFlags";
import {
  SPENDING_CHANNELS,
  generateSyntheticEconometricPanel,
  runSpendingElasticityAudit,
} from "../spendingElasticity";
import { states2027 } from "@/lib/countries/us/data/usStates2027";
import { ukRegions2027 } from "@/lib/countries/uk/data/ukRegions2027";
import { jpRegions2027 } from "@/lib/countries/jp/data/jpRegions2027";
import { caRegions2027 } from "@/lib/countries/ca/data/caRegions2027";
import type { State } from "@/lib/db/types/state";

function toFiscalBase(states: readonly State[]) {
  return {
    gdp: states.reduce((s, r) => s + (r.gdp ?? 0) * 1_000_000, 0),
    population: states.reduce((s, r) => s + (r.population ?? 0), 0),
  };
}

describe("Law ROI & Spending Elasticity Audit", () => {
  it("audits real US, UK, JP, and CA 2027 catalogs with finite costs and era scaling", () => {
    const usBase = toFiscalBase(states2027);
    const caBase = toFiscalBase(caRegions2027);
    expect(computeEraIncomeBandIndex("US", usBase)).toBeGreaterThan(10);
    expect(computeEraIncomeBandIndex("CA", caBase)).toBeCloseTo(1, 0);

    const report = runPoliticalLawRoiAudit({
      year: 2027,
      countries: [
        { countryId: "US", base: usBase },
        { countryId: "UK", base: toFiscalBase(ukRegions2027) },
        { countryId: "JP", base: toFiscalBase(jpRegions2027) },
        { countryId: "CA", base: caBase },
      ],
    });
    expect(report.countriesAudited).toBe(4);
    expect(report.lawsAudited).toBeGreaterThan(100);
    expect(report.steps.length).toBe(report.lawsAudited * 4);
    for (const s of report.steps) {
      expect(Number.isFinite(s.stepCost)).toBe(true);
      expect(Number.isFinite(s.stepPoints)).toBe(true);
    }
  });

  it("sweeps all 7 spending channels through METRIC_REGISTRY_SORTED with concave returns", () => {
    const report = runSpendingElasticityAudit({
      turns: 180,
      warmupTurns: 120,
      multipliers: [0.5, 1, 2, 4],
    });
    expect(report.channels.map((c) => c.channel)).toEqual([...SPENDING_CHANNELS]);

    const hc = report.channels.find((c) => c.channel === "healthcare")!;
    const t1 = hc.tiers.find((t) => t.multiplier === 1)!;
    const t2 = hc.tiers.find((t) => t.multiplier === 2)!;
    const t4 = hc.tiers.find((t) => t.multiplier === 4)!;

    const pm2 = t2.outcomes.find((o) => o.nodeId === "healthcare.preventableMortality")!;
    const pm4 = t4.outcomes.find((o) => o.nodeId === "healthcare.preventableMortality")!;
    const le4 = t4.outcomes.find((o) => o.nodeId === "healthcare.lifeExpectancy")!;
    const pr4 = t4.outcomes.find((o) => o.nodeId === "healthcare.physicianRate")!;

    expect(pr4.relation).toBe("direct");
    expect(le4.relation).toBe("same_category");
    expect(pm4.deltaFromBaseline).toBeLessThan(0);
    expect(le4.deltaFromBaseline).toBeGreaterThan(0);
    expect(pr4.deltaFromBaseline).toBeGreaterThan(0);
    expect(t4.mortalityModifier!).toBeLessThan(t1.mortalityModifier!);
    // Diminishing returns: 4x spend has strictly lower per-dollar efficiency than 2x.
    expect(Math.abs(pm4.deltaPerPctGdp!)).toBeLessThan(Math.abs(pm2.deltaPerPctGdp!));

    // Multi-hop indirect ripples must not emit false-positive DEAD_LEVER flags.
    const psDeadTest = report.flags.filter(
      (f) =>
        f.code === "DEAD_LEVER" && f.subject.startsWith("publicSafety->education.testPerformance")
    );
    expect(psDeadTest).toHaveLength(0);
  });

  it("flags DEAD_LEVER, TERRIBLE_MARGINAL_ROI, SPENDING_SATURATED, and ROUNDING_PLATEAU", () => {
    const deadLaw = classifyLawStepFlags({
      countryId: "US",
      lawId: "us.test",
      fromLevel: 2,
      toLevel: 3,
      stepCostPctGdp: 0.02,
      stepNetCostPctGdp: 0.02,
      stepPoints: 0,
      costPctGdpPerPoint: null,
      costPerPointRatioVsPrev: null,
    });
    expect(deadLaw.some((f) => f.code === "DEAD_LEVER")).toBe(true);

    const badSpend = classifySpendingStepFlags({
      channel: "healthcare",
      nodeId: "healthcare.lifeExpectancy",
      multiplier: 4,
      saturation: 0.88,
      deltaOutcome: 0.05,
      baselineValue: 78,
      efficiencyRatioVsBaseline: 0.12,
      relativeOutcomePct: 0.06,
      decimals: 2,
      plateauRemainingGapPct: 25,
      finalPerTurnStep: 0.001,
    });
    const codes = new Set(badSpend.map((f) => f.code));
    expect(codes.has("SPENDING_SATURATED")).toBe(true);
    expect(codes.has("TERRIBLE_MARGINAL_ROI")).toBe(true);
    expect(codes.has("ROUNDING_PLATEAU")).toBe(true);

    const indirectRipple = classifySpendingStepFlags({
      channel: "publicSafety",
      nodeId: "education.testPerformance",
      relation: "indirect",
      multiplier: 4,
      saturation: 0.78,
      deltaOutcome: 0,
      baselineValue: 86.6,
      efficiencyRatioVsBaseline: null,
      relativeOutcomePct: 0,
      decimals: 2,
      plateauRemainingGapPct: 50,
      finalPerTurnStep: 0,
    });
    expect(indirectRipple).toHaveLength(0);
  });

  it("runs all 4 hypothesis test methods cleanly on DAG panel and noise", () => {
    const panel = generateSyntheticEconometricPanel({ entities: 10, turnsPerEntity: 100 });

    const doseRes = testHypothesis(panel, {
      x: "spending.healthcare.pctGdp",
      y: "healthcare.preventableMortality",
      method: "dose_response",
      expectedDirection: "negative",
    });
    expect(["supported", "weak_or_diminishing"]).toContain(doseRes.verdict);
    expect(doseRes.primaryEstimate).toBeLessThan(0);

    const feRes = testHypothesis(panel, {
      x: "spending.healthcare.pctGdp",
      y: "healthcare.lifeExpectancy",
      method: "panel_fe",
      expectedDirection: "positive",
    });
    expect(feRes.verdict).toBe("supported");
    expect(feRes.primaryEstimate).toBeGreaterThan(0);

    const didRes = testHypothesis(panel, {
      x: "spending.healthcare.pctGdp",
      y: "healthcare.preventableMortality",
      method: "did",
      treatmentTurn: 50,
      expectedDirection: "negative",
    });
    expect(didRes.n).toBeGreaterThan(0);
    expect(Number.isFinite(didRes.primaryEstimate)).toBe(true);

    // Pure alternating noise should return null_or_noise.
    const noiseRows: PanelRow[] = [];
    for (let i = 0; i < 60; i++) {
      noiseRows.push({
        entityId: `n${i % 6}`,
        turn: i,
        metrics: {
          x: i,
          y: i % 2 === 0 ? 1 : -1,
        },
      });
    }
    const noiseRes = testHypothesis(noiseRows, {
      x: "x",
      y: "y",
      method: "ols",
    });
    expect(noiseRes.verdict).toBe("null_or_noise");
  });
});
