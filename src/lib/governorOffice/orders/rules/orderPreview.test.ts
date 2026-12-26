import { describe, expect, it } from "vitest";
import {
  classifyPolicyShiftLean,
  classifyTaxOrderLean,
  computeTaxOrderTargetRate,
  formatOrderTaxRate,
  parseRateFromPolicyOptionId,
  resolveOrderDescription,
  taxOrderStepSize,
} from "./orderPreview";

describe("classifyPolicyShiftLean", () => {
  it("marks a leftward policy shift as Left-leaning", () => {
    const result = classifyPolicyShiftLean(
      { economic: 0, social: 0 },
      { economic: -2, social: -1 }
    );
    expect(result).toEqual({
      lean: "left",
      label: "Left-leaning",
      shortLabel: "Left",
      economic: -2,
      social: -1,
    });
  });

  it("marks a rightward policy shift as Right-leaning even when still on the left side of the ladder", () => {
    const result = classifyPolicyShiftLean(
      { economic: -4, social: 0 },
      { economic: -2, social: 0 }
    );
    expect(result.lean).toBe("right");
    expect(result.label).toBe("Right-leaning");
    expect(result.economic).toBe(-2);
  });

  it("returns Centrist when both shift and proposed position are neutral", () => {
    const result = classifyPolicyShiftLean({ economic: 0, social: 0 }, { economic: 0, social: 0 });
    expect(result.lean).toBe("centrist");
    expect(result.label).toBe("Centrist");
    expect(result.shortLabel).toBe("Center");
  });
});

describe("classifyTaxOrderLean", () => {
  const salesSlider = { minRate: 0, maxRate: 20, taxType: "salesTax" };
  const lowIncomeSlider = { minRate: 0, maxRate: 30, taxType: "incomeTaxLow" };

  it("marks raising a standard tax as Left-leaning and cutting it as Right-leaning", () => {
    expect(classifyTaxOrderLean(salesSlider, 6, 8).label).toBe("Left-leaning");
    expect(classifyTaxOrderLean(salesSlider, 6, 4).label).toBe("Right-leaning");
  });

  it("flips direction for low-income tier hikes vs cuts to match NPC tax ideology", () => {
    expect(classifyTaxOrderLean(lowIncomeSlider, 10, 13).label).toBe("Right-leaning");
    expect(classifyTaxOrderLean(lowIncomeSlider, 10, 7).label).toBe("Left-leaning");
  });
});

describe("computeTaxOrderTargetRate", () => {
  const slider = { minRate: 0, maxRate: 20, step: 1 };

  it("steps by one tenth of the slider range per AP step", () => {
    expect(taxOrderStepSize(slider)).toBe(2);
    expect(computeTaxOrderTargetRate(slider, 6, 1, 1)).toEqual({
      beforeRate: 6,
      afterRate: 8,
      stepSize: 2,
      clamped: false,
      noOp: false,
    });
    expect(computeTaxOrderTargetRate(slider, 6, -1, 2)).toEqual({
      beforeRate: 6,
      afterRate: 2,
      stepSize: 2,
      clamped: false,
      noOp: false,
    });
  });

  it("reports noOp at the boundary and clamped when 2 steps add nothing past 1 step", () => {
    expect(computeTaxOrderTargetRate(slider, 0, -1, 1).noOp).toBe(true);
    const oneStepNearZero = computeTaxOrderTargetRate(slider, 1, -1, 1);
    expect(oneStepNearZero.noOp).toBe(false);
    expect(oneStepNearZero.clamped).toBe(false);
    expect(oneStepNearZero.afterRate).toBe(0);

    const twoStepsNearZero = computeTaxOrderTargetRate(slider, 1, -1, 2);
    expect(twoStepsNearZero.clamped).toBe(true);
    expect(twoStepsNearZero.afterRate).toBe(0);
  });

  it("supports fractional slider grids", () => {
    const fractional = { minRate: 0, maxRate: 15, step: 0.5 };
    expect(taxOrderStepSize(fractional)).toBe(1.5);
    expect(computeTaxOrderTargetRate(fractional, 5, 1, 1).afterRate).toBe(6.5);
  });
});

describe("parseRateFromPolicyOptionId & helpers", () => {
  it("parses rate-encoded policyOptionIds cleanly", () => {
    expect(parseRateFromPolicyOptionId("rate:7.5")).toBe(7.5);
    expect(parseRateFromPolicyOptionId("rate:0")).toBe(0);
    expect(parseRateFromPolicyOptionId("opt_1")).toBeNull();
    expect(parseRateFromPolicyOptionId("rate:")).toBeNull();
  });

  it("deduplicates identical policy and option descriptions", () => {
    expect(
      resolveOrderDescription(
        { description: "Sets the state sales tax rate." },
        { explanation: "Sets the state sales tax rate." }
      )
    ).toEqual({
      policyDescription: "Sets the state sales tax rate.",
      optionDescription: null,
    });
    expect(
      resolveOrderDescription(
        { description: "State transit policy." },
        { explanation: "Expands bus and rail funding." }
      )
    ).toEqual({
      policyDescription: "State transit policy.",
      optionDescription: "Expands bus and rail funding.",
    });
  });

  it("formats tax rates cleanly", () => {
    expect(formatOrderTaxRate(7)).toBe("7%");
    expect(formatOrderTaxRate(7.5)).toBe("7.5%");
  });
});
