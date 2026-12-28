import { describe, expect, it } from "vitest";
import {
  runAppropriationsDeliveryAudit,
  runCorporateMarginShockAudit,
  runVoterApprovalRoiAudit,
} from "../approvalAndMarginsAudit";
import { runPoliticalLawRoiAudit } from "../catalogAudit";
import { runComparativeEffectiveness, runEconomistSuite } from "../comparativeEffectiveness";
import { runSpendingElasticityAudit } from "../spendingElasticity";
import { runTaxLafferAudit } from "../taxLafferAudit";
import {
  evaluateBalanceGate,
  simulatePolicyBundle,
  simulateWhatIfSpending,
} from "../whatIfAndPortfolio";
import { states2027 } from "@/lib/countries/us/data/usStates2027";
import { ukRegions2027 } from "@/lib/countries/uk/data/ukRegions2027";
import type { State } from "@/lib/db/types/state";

function toFiscalBase(states: readonly State[]) {
  return {
    gdp: states.reduce((s, r) => s + (r.gdp ?? 0) * 1_000_000, 0),
    population: states.reduce((s, r) => s + (r.population ?? 0), 0),
  };
}

describe("expanded whole-economy econometrics suite", () => {
  it("audits Laffer revenue caps, sales tax drag, tariffs, and tax sliders", () => {
    const report = runTaxLafferAudit({ countries: ["US", "UK"], year: 2027 });
    const us = report.lafferCurves.find((c) => c.countryId === "US")!;
    const at40 = us.points.find((p) => p.rawSharePct === 40)!;
    const at60 = us.points.find((p) => p.rawSharePct === 60)!;
    expect(at40.marginalYieldPerDollar).toBeCloseTo(1.0, 4);
    expect(at60.marginalYieldPerDollar).toBeCloseTo(0.4, 4);

    const sales = report.salesTaxDrag.find((c) => c.countryId === "US")!;
    expect(sales.points[sales.points.length - 1].growthDragPp).toBeLessThan(0);
    expect(report.tariffNegativeAtPct).not.toBeNull();
    expect(report.taxSlidersAudited).toBeGreaterThan(0);
  });

  it("audits voter approval ROI and detects deficit-trap laws", () => {
    const usBase = toFiscalBase(states2027);
    const report = runVoterApprovalRoiAudit([{ countryId: "US", base: usBase }], 2027);
    expect(report.lawsEvaluated).toBeGreaterThan(50);
    expect(report.topApprovalRoi.length).toBeGreaterThan(0);
    for (const r of report.topApprovalRoi) {
      expect(Number.isFinite(r.approvalGainCenter)).toBe(true);
      expect(Number.isFinite(r.approvalGainLeft)).toBe(true);
      expect(Number.isFinite(r.approvalGainRight)).toBe(true);
    }
    expect(report.deficitTrapLaws.every((r) => r.netApprovalIfDeficitFinanced < 0)).toBe(true);
  });

  it("computes 9x15 corporate sector margin shockwaves", () => {
    const report = runCorporateMarginShockAudit(2027);
    expect(report.categories).toHaveLength(9);
    expect(report.sectors).toHaveLength(15);
    const infra = report.categories.find((c) => c.category === "infrastructure")!;
    expect(infra.maxAbsDeltaPp).toBeGreaterThan(0);
    const defense = report.categories.find((c) => c.category === "defense")!;
    expect(defense.maxAbsDeltaPp).toBeGreaterThan(0);
  });

  it("audits appropriations diminishing returns and multiplicative bottlenecks", () => {
    const report = runAppropriationsDeliveryAudit();
    const at50 = report.curve.find((c) => c.fundingRatio === 0.5)!;
    const at100 = report.curve.find((c) => c.fundingRatio === 1.0)!;
    const at200 = report.curve.find((c) => c.fundingRatio === 2.0)!;
    expect(at50.effectStrength).toBeCloseTo(0.5833, 3);
    expect(at100.effectStrength).toBeCloseTo(1.0, 4);
    expect(at200.effectStrength).toBeCloseTo(1.3333, 3);

    const dual = report.bottlenecks.find((b) => b.scenario === "dual_bottleneck_50_50")!;
    expect(dual.implementationFactor).toBeCloseTo(0.25, 6);
  });

  it("produces comparative showdowns and the 12-question Economist scorecard", () => {
    const countries = [
      { countryId: "US" as const, base: toFiscalBase(states2027) },
      { countryId: "UK" as const, base: toFiscalBase(ukRegions2027) },
    ];
    const lawReport = runPoliticalLawRoiAudit({ countries, year: 2027 });
    const spendReport = runSpendingElasticityAudit({ turns: 120, warmupTurns: 120 });
    const taxReport = runTaxLafferAudit({ countries: ["US", "UK"], year: 2027 });
    const approvalReport = runVoterApprovalRoiAudit(countries, 2027);
    const marginReport = runCorporateMarginShockAudit(2027);
    const deliveryReport = runAppropriationsDeliveryAudit();
    const comparativeReport = runComparativeEffectiveness(spendReport);
    const suiteReport = runEconomistSuite({
      lawReport,
      spendReport,
      taxReport,
      approvalReport,
      marginReport,
      deliveryReport,
      comparativeReport,
    });

    expect(comparativeReport.showdowns.length).toBeGreaterThan(0);
    expect(suiteReport.scorecard).toHaveLength(12);
    expect(suiteReport.counts.pass + suiteReport.counts.warn + suiteReport.counts.fail).toBe(12);
  });

  it("runs What-If tuner, policy bundle stress tests, and balance gate", () => {
    const whatIf = simulateWhatIfSpending({
      channel: "healthcare",
      proposedHalfSat: 8000,
    });
    expect(whatIf.rows).toHaveLength(6);
    const at1 = whatIf.rows.find((r) => r.multiplier === 1)!;
    expect(at1.proposedSaturation).toBeLessThan(at1.currentSaturation);
    expect(at1.proposedMortalityMod).toBeDefined();

    const bundle = simulatePolicyBundle({
      countryId: "US",
      base: toFiscalBase(states2027),
      year: 2027,
      presetName: "welfare_expansion",
    });
    expect(bundle.lawsChanged).toBeGreaterThan(0);
    expect(bundle.deltaCostPctGdp).toBeGreaterThan(0);
    expect(bundle.topSectorImpacts.length).toBeGreaterThan(0);

    const passGate = evaluateBalanceGate({
      scorecard: [],
      counts: { pass: 12, warn: 0, fail: 0, totalFlags: 0 },
      allFlags: [],
    });
    expect(passGate.passed).toBe(true);

    const failGate = evaluateBalanceGate({
      scorecard: [
        {
          id: "Q06",
          category: "Dead-Lever Check",
          question: "test",
          status: "FAIL",
          headlineMetric: "0",
          eli5Finding: "dead",
        },
      ],
      counts: { pass: 11, warn: 0, fail: 1, totalFlags: 1 },
      allFlags: [],
    });
    expect(failGate.passed).toBe(false);
    expect(failGate.reasons.length).toBeGreaterThan(0);
  });
});
