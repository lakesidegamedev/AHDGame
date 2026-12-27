import { describe, it, expect } from "vitest";
import {
  validateTaxRates,
  validateProgramLevels,
  validateBudget,
  UK_TAX_LEVER_IDS,
  LEGACY_INCOME_TAX_ERROR,
} from "@/lib/countries/uk/budget/budgetValidation";

describe("UK_TAX_LEVER_IDS", () => {
  it("offers the expanded income-tax and capital-gains tier levers the Budget can compile", () => {
    expect(UK_TAX_LEVER_IDS.has("uk.tax.incomeTax__income_low")).toBe(true);
    expect(UK_TAX_LEVER_IDS.has("uk.tax.incomeTax__income_middle")).toBe(true);
    expect(UK_TAX_LEVER_IDS.has("uk.tax.incomeTax__income_high")).toBe(true);
    expect(UK_TAX_LEVER_IDS.has("uk.tax.incomeTax__capital_high")).toBe(true);
    expect(UK_TAX_LEVER_IDS.has("uk.tax.salesTax")).toBe(true);
    expect(UK_TAX_LEVER_IDS.size).toBeGreaterThan(0);
  });
  it("does not offer the consolidated income-tax law that cannot be compiled", () => {
    expect(UK_TAX_LEVER_IDS.has("uk.tax.incomeTax")).toBe(false);
  });
});

describe("validateTaxRates", () => {
  it("accepts real levers within range", () => {
    expect(
      validateTaxRates({ "uk.tax.incomeTax__income_high": 60, "uk.tax.salesTax": 20 }).ok
    ).toBe(true);
  });
  it("explains that the consolidated income-tax lever must be split by tier", () => {
    expect(validateTaxRates({ "uk.tax.incomeTax": 60 })).toEqual({
      ok: false,
      error: LEGACY_INCOME_TAX_ERROR,
    });
  });
  it("rejects an unknown lever", () => {
    expect(validateTaxRates({ "uk.tax.wealthTax": 5 }).ok).toBe(false);
  });
  it("rejects out-of-range rates", () => {
    expect(validateTaxRates({ "uk.tax.incomeTax__income_high": -1 }).ok).toBe(false);
    expect(validateTaxRates({ "uk.tax.incomeTax__income_high": 101 }).ok).toBe(false);
  });
  it("uses each law's real rate grid", () => {
    expect(validateTaxRates({ "uk.tax.payrollTax": 10.2 }).ok).toBe(true);
    expect(validateTaxRates({ "uk.tax.payrollTax": 10.1 }).ok).toBe(false);
  });
});

describe("validateProgramLevels", () => {
  it("accepts UK national programme-law levels", () => {
    expect(validateProgramLevels({ "uk.defense.armedForces.primary": 1 }).ok).toBe(true);
  });
  it("rejects tax laws, regional laws, and levels outside the statutory ladder", () => {
    expect(validateProgramLevels({ "uk.tax.incomeTax": 1 }).ok).toBe(false);
    expect(validateProgramLevels({ "uk.defense.armedForces.primary": 5 }).ok).toBe(false);
  });
});

describe("validateBudget", () => {
  it("passes a well-formed budget", () => {
    expect(
      validateBudget({
        taxRates: { "uk.tax.incomeTax__income_high": 25 },
        programLevels: { "uk.defense.armedForces.primary": 1 },
      }).ok
    ).toBe(true);
  });
  it("fails on either half", () => {
    expect(
      validateBudget({
        taxRates: { "uk.tax.bad": 1 },
        programLevels: {},
      }).ok
    ).toBe(false);
  });
});
