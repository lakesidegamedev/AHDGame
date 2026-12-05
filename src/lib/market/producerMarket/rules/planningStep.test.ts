import { describe, expect, it } from "vitest";
import { producerPlanningSiteChange } from "../planningRules";
import { dampProducerPlanningStep, tightenProducerPlanningOscillation } from "./planningStep";

describe("producer planning damping", () => {
  it.each([
    ["rises", [110, 125, 125, 200]],
    ["drops", [90, 75, 75, 0]],
  ] as const)("keeps monotonic %s bit-exact", (_, targets) => {
    let previous = 100;
    let previousDelta = 0;
    for (const target of targets) {
      expect(tightenProducerPlanningOscillation(target - previous, previousDelta, 0, 0)).toBe(
        undefined
      );
      const expected =
        target <= previous
          ? target
          : previous + (target - previous) * (previousDelta > 0 ? 0.75 : 0.5);
      const next = dampProducerPlanningStep(previous, target, previousDelta, 0, 0);
      expect(next).toBe(expected);
      expect(next).toBe(dampProducerPlanningStep(previous, target, previousDelta));
      previousDelta = next - previous;
      previous = next;
    }
  });

  it("accelerates consecutive upward steps and keeps the first step damped", () => {
    expect(dampProducerPlanningStep(0, 100, 0)).toBe(50);
    expect(dampProducerPlanningStep(50, 100, 50)).toBe(87.5);
    expect(dampProducerPlanningStep(87.5, 100, 37.5)).toBe(96.875);
    expect(dampProducerPlanningStep(96.875, 100, -1)).toBe(97.125);
    expect(dampProducerPlanningStep(50, 100, 10, 1)).toBe(75);
  });

  it("keeps the original reversal step and ignores zero deltas when counting reversals", () => {
    expect(dampProducerPlanningStep(100, 40, 20)).toBe(95);
    expect(tightenProducerPlanningOscillation(-60, 20, 0, 0)).toEqual({
      reversalCount: 1,
      oscillationBound: 20,
    });
    expect(tightenProducerPlanningOscillation(0, 20, 1, 20)).toBeUndefined();
    expect(tightenProducerPlanningOscillation(-60, 0, 1, 20)).toBeUndefined();
    expect(tightenProducerPlanningOscillation(60, -20, 255, 4)).toEqual({
      reversalCount: 255,
      oscillationBound: 1,
    });
  });

  const cycles: [string, (pass: number, previous: number) => number][] = [
    ["period 2", (pass) => (pass % 2 < 1 ? 180 : 40)],
    ["period 3 (+, +, -)", (pass) => (pass % 3 < 2 ? 180 : 40)],
    ["period 4 (+, +, +, -)", (pass) => (pass % 4 < 3 ? 180 : 40)],
    ["a discontinuous target", (_pass, previous) => (previous < 100 ? 180 : 40)],
  ];

  it.each(cycles)("converges %s in fewer than 15 passes", (_, targetAt) => {
    let previous = 100;
    let previousDelta = 0;
    let reversalCount = 0;
    let oscillationBound = 0;
    let passes = 0;
    for (; passes < 64; passes++) {
      const target = targetAt(passes, previous);
      const oscillation = tightenProducerPlanningOscillation(
        target - previous,
        previousDelta,
        reversalCount,
        oscillationBound
      );
      if (oscillation) {
        if (reversalCount >= 2) expect(oscillation.oscillationBound).toBeLessThan(oscillationBound);
        ({ reversalCount, oscillationBound } = oscillation);
      }
      const next = dampProducerPlanningStep(
        previous,
        target,
        previousDelta,
        reversalCount,
        oscillationBound
      );
      if (reversalCount >= 2)
        expect(Math.abs(next - previous)).toBeLessThanOrEqual(oscillationBound + 1e-12);
      if (!producerPlanningSiteChange("site", previous, next, 1)) break;
      previousDelta = next - previous;
      previous = next;
    }
    expect(reversalCount).toBeGreaterThanOrEqual(2);
    expect(passes + 1).toBeLessThan(15);
  });

  it("contracts a slow same-direction drift after two reversals", () => {
    let previous = 100;
    let previousDelta = 0;
    let reversalCount = 0;
    let oscillationBound = 0;
    let passes = 0;
    for (; passes < 20; passes++) {
      const target = passes === 0 ? 160 : passes === 1 ? 40 : 180;
      const oscillation = tightenProducerPlanningOscillation(
        target - previous,
        previousDelta,
        reversalCount,
        oscillationBound
      );
      if (oscillation) ({ reversalCount, oscillationBound } = oscillation);
      const next = dampProducerPlanningStep(
        previous,
        target,
        previousDelta,
        reversalCount,
        oscillationBound
      );
      if (!producerPlanningSiteChange("site", previous, next, 1)) break;
      previousDelta = next - previous;
      previous = next;
    }
    expect(reversalCount).toBe(2);
    expect(passes + 1).toBeLessThan(12);
  });
});
