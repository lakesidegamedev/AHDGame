import { describe, expect, it } from "vitest";
import { evaluateLeveragedBuyout, suggestedTakeoverLoan } from "./leveragedBuyout";

describe("leveragedBuyout", () => {
  it("approves a disciplined bank-backed buyout within equity, leverage, and coverage limits", () => {
    const res = evaluateLeveragedBuyout({
      purchasePrice: 100,
      buyerEquityCash: 25,
      buyerAnnualEbitda: 10,
      targetAnnualEbitda: 15,
      existingBuyerDebt: 10,
      existingTargetDebt: 15,
      annualInterestRate: 0.08,
    });
    expect(res.approved).toBe(true);
    expect(res.debtRequired).toBe(75);
    expect(res.proFormaDebtToEbitda).toBe(4);
    expect(res.interestCoverage).toBeCloseTo(3.13, 2);
  });

  it("rejects excessive leverage and thin buyer equity with clear reasons", () => {
    const res = evaluateLeveragedBuyout({
      purchasePrice: 600,
      buyerEquityCash: 20,
      buyerAnnualEbitda: 10,
      targetAnnualEbitda: 40,
      existingBuyerDebt: 5,
      existingTargetDebt: 0,
      annualInterestRate: 0.1,
    });
    expect(res.approved).toBe(false);
    expect(res.rejectionReasons).toEqual([
      "insufficient_equity_share",
      "leverage_cap_exceeded",
      "insufficient_interest_coverage",
    ]);
  });

  it("suggests the shortfall, never more than a bank will fund", () => {
    expect(suggestedTakeoverLoan(1000, 600)).toBe(408);
    expect(suggestedTakeoverLoan(1000, 0)).toBe(850);
    expect(suggestedTakeoverLoan(1000, 5000)).toBe(850);
  });
});
