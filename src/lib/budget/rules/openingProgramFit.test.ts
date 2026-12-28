import { describe, expect, it } from "vitest";
import {
  composeProgramScales,
  openingProgramFitFactors,
  openingTargetsForBook,
} from "./openingProgramFit";

const base = {
  gdp: 1000,
  annualRevenue: 420,
  annualDebtService: 20,
  spendingTotal: 200,
  programCostByCategory: { healthcare: 10, defense: 84, welfare: 6, other: 50 },
  seededByCategory: { health: 100, defense: 30, socialSecurity: 70, environment: 20 },
};

const total = (factors: Record<string, number>) =>
  Object.entries(base.programCostByCategory).reduce((sum, [k, v]) => sum + v * factors[k]!, 0);

describe("opening program fit", () => {
  it("matches seeded names to the book and folds the rest into other", () => {
    expect(openingTargetsForBook(base.seededByCategory, base.programCostByCategory)).toEqual({
      healthcare: 100,
      defense: 30,
      welfare: 70,
      other: 20,
    });
  });
  it("opens just short of balance after coupons and fixed costs", () => {
    const factors = openingProgramFitFactors(base)!;
    const fixed = 200 - 20 - 150;
    expect(total(factors) + fixed + 20 - 420).toBeCloseTo(5, 6);
    expect(factors.healthcare! * 10).toBeCloseTo((factors.defense! * 84 * 100) / 30, 6);
  });
  it("leaves a budget alone when coupons already exceed income", () => {
    expect(openingProgramFitFactors({ ...base, annualDebtService: 500 })).toBeNull();
    expect(openingProgramFitFactors({ ...base, seededByCategory: undefined })).toBeNull();
  });
  it("stacks a later fit on the first", () => {
    expect(composeProgramScales({ health: 4, defense: 0.5 }, { health: 0.5 })).toEqual({
      health: 2,
      defense: 0.5,
    });
  });
});
