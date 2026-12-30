import { describe, expect, it } from "vitest";
import { orderRateStillInForce } from "./orderTaxStillInForce";

describe("orderRateStillInForce", () => {
  it("holds while the rate is where the order put it", () => {
    expect(orderRateStillInForce("salesTax", 8, { salesTax: 8 })).toBe(true);
  });

  it("holds while a large change is still phasing in", () => {
    expect(orderRateStillInForce("vat", 22, { vat: 19 }, { vat: 22 })).toBe(true);
  });

  it("ends when a newer law set another rate", () => {
    expect(orderRateStillInForce("salesTax", 8, { salesTax: 5 })).toBe(false);
    expect(orderRateStillInForce("vat", 22, { vat: 22 }, { vat: 15 })).toBe(false);
  });

  it("sees an all-incomes law that replaced an order on one income tier", () => {
    const afterLaw = { incomeTax: 30, incomeTaxLow: 30, incomeTaxMiddle: 30, incomeTaxHigh: 30 };
    expect(orderRateStillInForce("incomeTaxLow", 12, afterLaw)).toBe(false);
  });

  it("sees a one-tier law that replaced part of an all-incomes order", () => {
    const afterLaw = { incomeTax: 21, incomeTaxLow: 10, incomeTaxMiddle: 25, incomeTaxHigh: 25 };
    expect(orderRateStillInForce("incomeTax", 25, afterLaw)).toBe(false);
    expect(
      orderRateStillInForce("incomeTax", 25, {
        incomeTax: 25,
        incomeTaxLow: 25,
        incomeTaxMiddle: 25,
        incomeTaxHigh: 25,
      })
    ).toBe(true);
  });

  it("treats an unknown rate as nothing newer to protect", () => {
    expect(orderRateStillInForce("salesTax", 8, undefined)).toBe(true);
    expect(orderRateStillInForce("salesTax", 8, {})).toBe(true);
  });
});
