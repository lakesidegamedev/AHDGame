import { describe, expect, it } from "vitest";
import { appropriationEffectStrength } from "./effectStrength";
import {
  scaleLineBonuses,
  scaleProgramBonus,
  spendingChannelBonusSpecs,
  summarizeNationalBonusImpacts,
  type ProgramBonusSpec,
} from "./bonuses";

describe("appropriations bonus scaling rules", () => {
  it("scales political statute points with diminishing returns across 0% to 200%", () => {
    const spec: ProgramBonusSpec = {
      metricId: "defense.armedForces",
      metricLabel: "Armed Forces Strength and Readiness",
      domain: "Defense & Foreign Affairs",
      kind: "politicalPoints",
      baseValue: 50,
      unit: "pts",
      higherIsBetter: true,
      note: "Primary statute (Level 4)",
    };

    const at50 = scaleProgramBonus(spec, 100, 50);
    expect(at50.baselineValue).toBeCloseTo(50, 6);
    expect(at50.proposedValue).toBeCloseTo(50 * appropriationEffectStrength(0.5), 6);
    expect(at50.deltaFromCurrent).toBeLessThan(0);
    expect(at50.sentiment).toBe("negative");

    const at150 = scaleProgramBonus(spec, 100, 150);
    expect(at150.proposedValue).toBeCloseTo(62.5, 6);
    expect(at150.deltaFromCurrent).toBeCloseTo(12.5, 6);
    expect(at150.sentiment).toBe("positive");

    const at200 = scaleProgramBonus(spec, 100, 200);
    expect(at200.proposedValue).toBeCloseTo(50 * (4 / 3), 6);
    // Diminishing returns: going 150% -> 200% adds less than going 100% -> 150%.
    expect(at200.proposedValue - at150.proposedValue).toBeLessThan(
      at150.proposedValue - at150.baselineValue
    );
  });

  it("scales spending channel metrics via per-capita saturation and respects lower-is-better polarity", () => {
    const eduSpecs = spendingChannelBonusSpecs("education", 529_000_000_000, 335_000_000);
    expect(eduSpecs.length).toBeGreaterThanOrEqual(3);
    const grad = eduSpecs.find((s) => s.metricId === "education.highSchoolGradRate")!;
    const raised = scaleProgramBonus(grad, 100, 150);
    const cut = scaleProgramBonus(grad, 100, 25);
    expect(raised.proposedValue).toBeGreaterThan(raised.currentValue);
    expect(raised.sentiment).toBe("positive");
    expect(cut.proposedValue).toBeLessThan(cut.currentValue);
    expect(cut.sentiment).toBe("negative");

    const infraSpecs = spendingChannelBonusSpecs("infrastructure", 420_000_000_000, 335_000_000);
    const gap = infraSpecs.find(
      (s) => s.metricId === "infrastructure.infrastructureInvestmentGap"
    )!;
    // Raising infrastructure lowers the investment gap -> negative delta, POSITIVE sentiment.
    const raisedInfra = scaleProgramBonus(gap, 100, 150);
    expect(raisedInfra.deltaFromCurrent).toBeLessThan(0);
    expect(raisedInfra.sentiment).toBe("positive");
    const cutInfra = scaleProgramBonus(gap, 100, 50);
    expect(cutInfra.deltaFromCurrent).toBeGreaterThan(0);
    expect(cutInfra.sentiment).toBe("negative");
  });

  it("summarizes aggregate national metric deltas cleanly across multiple programs", () => {
    const sharedMetric: ProgramBonusSpec = {
      metricId: "education.attainment",
      metricLabel: "Educational Attainment and Literacy",
      domain: "Education, Science & Skills",
      kind: "politicalPoints",
      baseValue: 25,
      unit: "pts",
      higherIsBetter: true,
    };
    const secondaryMetric: ProgramBonusSpec = {
      metricId: "education.attainment",
      metricLabel: "Educational Attainment and Literacy",
      domain: "Education, Science & Skills",
      kind: "politicalPoints",
      baseValue: 5,
      unit: "pts",
      higherIsBetter: true,
    };

    const lines = [
      {
        programId: "p1",
        fixed: false,
        currentPercent: 100,
        proposedPercent: 150,
        bonuses: [sharedMetric],
      },
      {
        programId: "p2",
        fixed: false,
        currentPercent: 100,
        proposedPercent: 150,
        bonuses: [secondaryMetric],
      },
      {
        programId: "fixed-1",
        fixed: true,
        currentPercent: 100,
        proposedPercent: 200,
        bonuses: [sharedMetric],
      },
    ];

    // Fixed line ignores proposedPercent override and remains neutral.
    expect(scaleLineBonuses(lines[2])[0].deltaFromCurrent).toBe(0);

    const summary = summarizeNationalBonusImpacts(lines);
    expect(summary).toHaveLength(1);
    expect(summary[0].metricId).toBe("education.attainment");
    // 25 * 0.25 + 5 * 0.25 = 7.5 pts total across 2 programs.
    expect(summary[0].totalDeltaFromCurrent).toBeCloseTo(7.5, 6);
    expect(summary[0].programCount).toBe(2);
    expect(summary[0].sentiment).toBe("positive");
  });
});
