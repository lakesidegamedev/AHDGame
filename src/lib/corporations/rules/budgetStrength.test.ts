import { describe, expect, it } from "vitest";
import { budgetStrength, budgetStrengthText } from "./budgetStrength";

describe("budget strength", () => {
  it("fades without a budget and rises with one", () => {
    const company = {
      logisticsStrength: 40,
      rdScore: 40,
      marketingStrength: 40,
      marketingDecayRate: 0.02,
    };
    for (const budget of ["marketing", "logistics", "research"] as const) {
      expect(budgetStrength(company, budget, 0).net).toBeLessThan(0);
      expect(budgetStrength(company, budget, 1e12).net).toBeGreaterThan(0);
    }
  });

  it("says where the strength is heading", () => {
    expect(budgetStrengthText({ now: 40, net: 1, settles: 62.4 })).toBe(
      "Strength 40, rising towards 62."
    );
    expect(budgetStrengthText({ now: 40, net: -1.2, settles: null })).toBe(
      "Strength 40, down 1.20 a turn."
    );
    expect(budgetStrengthText({ now: 0, net: 0, settles: 0 })).toBe("Strength 0, holding steady.");
  });
});
