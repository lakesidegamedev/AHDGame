import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import {
  corporateEquityLeverageMultiple,
  corporateLoanSpreadPp,
  maxPrincipalFromEquity,
  preDebtServiceCorpIncome,
} from "./corporateUnderwriting";
import { corporateLoanServiceAnchorByCorpId } from "@/lib/corporations/rules/corporateLoanService";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

describe("corporateUnderwriting", () => {
  it("maps credit ratings to risk-tiered corporate loan spreads", () => {
    expect(corporateLoanSpreadPp("AAA")).toBe(0);
    expect(corporateLoanSpreadPp("AA")).toBe(0);
    expect(corporateLoanSpreadPp("A")).toBe(0.5);
    expect(corporateLoanSpreadPp("BBB")).toBe(0.5);
    expect(corporateLoanSpreadPp("BB")).toBe(1.5);
    expect(corporateLoanSpreadPp("B")).toBe(3.0);
    expect(corporateLoanSpreadPp("CCC")).toBe(3.0);
    expect(corporateLoanSpreadPp(undefined)).toBe(0);
  });

  it("caps new borrowing by credit-tiered net book equity multiple minus existing debt", () => {
    expect(corporateEquityLeverageMultiple("AAA")).toBe(2.0);
    expect(corporateEquityLeverageMultiple("A")).toBe(1.5);
    expect(corporateEquityLeverageMultiple("BBB")).toBe(1.25);
    expect(corporateEquityLeverageMultiple("BB")).toBe(0.75);
    expect(corporateEquityLeverageMultiple("B")).toBe(0.5);

    // $100M net book equity at AA (2x = $200M max total debt) with $80M existing -> $120M cap
    expect(
      maxPrincipalFromEquity({
        netBookEquity: 100_000_000,
        existingTotalDebt: 80_000_000,
        creditRating: "AA",
      })
    ).toBe(120_000_000);

    // Already above cap -> 0
    expect(
      maxPrincipalFromEquity({
        netBookEquity: 50_000_000,
        existingTotalDebt: 120_000_000,
        creditRating: "AA",
      })
    ).toBe(0);
  });

  it("reconstructs pre-debt-service cash flow by adding back dividends and coupon income", () => {
    expect(
      preDebtServiceCorpIncome({
        income: 100_000,
        dividendPaidPerTurn: 50_000,
        perTurnBondCouponIncome: 20_000,
      })
    ).toBe(170_000);
    // Minimal test fixtures with income only stay unchanged.
    expect(preDebtServiceCorpIncome({ income: 500_000 })).toBe(500_000);
  });
});

describe("corporateLoanServiceAnchorByCorpId", () => {
  it("computes per-corp scheduled bank-loan interest and total payment in anchor units", () => {
    const corpA = new ObjectId();
    const corpB = new ObjectId();
    const fx = new Map([
      ["USD" as const, 1],
      ["EUR" as const, 2],
    ]);
    const maps = corporateLoanServiceAnchorByCorpId(
      [
        {
          borrowerId: corpA,
          outstanding: 48_000,
          currency: "USD",
          status: "current",
          ratePercent: 12,
          originatedTurn: 100,
          termTurns: 48,
        },
        {
          borrowerId: corpB,
          outstanding: 96_000,
          currency: "EUR",
          status: "arrears",
          ratePercent: 6,
          originatedTurn: 100,
          termTurns: 48,
          arrearsTurns: 1,
          unpaidInterest: 100,
        },
        // Defaulted loans do not charge scheduled servicing
        {
          borrowerId: corpA,
          outstanding: 10_000,
          currency: "USD",
          status: "defaulted",
          ratePercent: 10,
          originatedTurn: 50,
          termTurns: 48,
        },
      ],
      fx,
      101
    );

    const expectedInterestA = (48_000 * 0.12) / TURNS_PER_YEAR;
    const expectedPrincipalA = 48_000 / 48;
    expect(maps.interestAnchorByCorpId.get(corpA.toString())).toBeCloseTo(expectedInterestA, 6);
    expect(maps.paymentAnchorByCorpId.get(corpA.toString())).toBeCloseTo(
      expectedInterestA + expectedPrincipalA,
      6
    );

    // EUR rate is 2 local per 1 anchor; tax-deductible interest excludes carried-forward
    // unpaidInterest (100), while scheduled payment reservation still includes it.
    const eurCurrentInterest = (96_000 * 0.06) / TURNS_PER_YEAR;
    const eurPrincipal = 96_000 / 48;
    expect(maps.interestAnchorByCorpId.get(corpB.toString())).toBeCloseTo(
      eurCurrentInterest / 2,
      6
    );
    expect(maps.paymentAnchorByCorpId.get(corpB.toString())).toBeCloseTo(
      (eurCurrentInterest + 100 + eurPrincipal) / 2,
      6
    );
  });
});
