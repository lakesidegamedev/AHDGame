import { describe, expect, it } from "vitest";
import type { FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import {
  MIN_PARTIAL_SOVEREIGN_COUPON_LOCAL,
  planSovereignCouponInstallment,
  remainingSovereignCouponFraction,
  remainingSovereignCouponLocal,
  sovereignCouponHasPlayerHolder,
  sovereignCouponSettlementOrder,
} from "./sovereignCoupons";

function claim(
  id: string,
  dueTurn: number,
  holders: FundedSovereignCouponClaim["holders"],
  anchorRate = 40.99649779935368
): FundedSovereignCouponClaim {
  const amountLocal = holders.reduce((sum, holder) => sum + holder.amountLocal, 0);
  return {
    id,
    bondId: `bond-${id}`,
    dueTurn,
    countryId: "TR",
    currencyCode: "TRY",
    amountLocal,
    anchorRate,
    holders,
  };
}

describe("sovereign coupon priority and partial paydown rules", () => {
  it("prioritizes player-bearing claims ahead of older synthetic-only claims", () => {
    const olderPool = claim("pool-500", 500, [
      { kind: "publicFloat", amountLocal: 500_000, amountAnchor: 12_500, currencyCode: "TRY" },
    ]);
    const olderFund = claim("fund-510", 510, [
      { kind: "fund", id: "f1", amountLocal: 100_000, amountAnchor: 2_500 },
    ]);
    const olderNpp = claim("npp-520", 520, [
      { kind: "npp", id: "n1", amountLocal: 50_000, amountAnchor: 1_250 },
    ]);
    const newerCorp = claim("corp-570", 570, [
      {
        kind: "corporation",
        id: "c1",
        amountLocal: 158_286_000_000,
        amountAnchor: 3_860_963_949,
        currencyCode: "TRY",
        payeeCurrencyCode: "USD",
        payeeLocalPerAnchor: 0.83244,
      },
    ]);
    const newerChar = claim("char-575", 575, [
      {
        kind: "character",
        id: "ch1",
        amountLocal: 1_000,
        amountAnchor: 25,
        currencyCode: "TRY",
        personalBalancePath: "currencyBalances.personal.TRY",
      },
    ]);
    const mixedOlder = claim("mixed-565", 565, [
      { kind: "publicFloat", amountLocal: 10_000, amountAnchor: 250, currencyCode: "TRY" },
      {
        kind: "imperial",
        id: "imp1",
        amountLocal: 5_000,
        amountAnchor: 125,
        currencyCode: "TRY",
        personalBalancePath: "cashOnHand",
      },
    ]);

    expect(sovereignCouponHasPlayerHolder(olderPool)).toBe(false);
    expect(sovereignCouponHasPlayerHolder(olderFund)).toBe(false);
    expect(sovereignCouponHasPlayerHolder(olderNpp)).toBe(false);
    expect(sovereignCouponHasPlayerHolder(newerCorp)).toBe(true);
    expect(sovereignCouponHasPlayerHolder(newerChar)).toBe(true);
    expect(sovereignCouponHasPlayerHolder(mixedOlder)).toBe(true);

    const ordered = sovereignCouponSettlementOrder([
      olderPool,
      newerChar,
      olderFund,
      newerCorp,
      olderNpp,
      mixedOlder,
    ]);
    expect(ordered.map((row) => row.id)).toEqual([
      "mixed-565",
      "corp-570",
      "char-575",
      "pool-500",
      "fund-510",
      "npp-520",
    ]);
  });

  it("telescopes multi-turn pro-rata partial paydowns to 100% of every frozen holder leg", () => {
    const rate = 40.99649779935368;
    const corpLocal = 158_285_974_025.67;
    const fundLocal = 25_974.33;
    const bigClaim = claim(
      "tr-570",
      570,
      [
        {
          kind: "corporation",
          id: "corp-ben",
          amountLocal: corpLocal,
          amountAnchor: corpLocal / rate,
          currencyCode: "TRY",
          payeeCurrencyCode: "USD",
          payeeLocalPerAnchor: 0.8324421146084753,
        },
        {
          kind: "fund",
          id: "fund-tr",
          amountLocal: fundLocal,
          amountAnchor: fundLocal / rate,
        },
      ],
      rate
    );

    const cashSlices = [37_341_439_489.49, 12_100_000_000, 45_000_000_000, 100_000_000_000];
    let paidLocal = 0;
    let corpPaidLocal = 0;
    let corpPaidAnchor = 0;
    let fundPaidLocal = 0;
    let fundPaidAnchor = 0;
    let completed = false;

    for (const cash of cashSlices) {
      const plan = planSovereignCouponInstallment({
        claim: bigClaim,
        alreadyPaidLocal: paidLocal,
        availableCashLocal: cash,
        allowPartial: true,
      });
      expect(plan).not.toBeNull();
      expect(plan!.installment.amountLocal).toBeLessThanOrEqual(cash);
      expect(
        plan!.installment.holders.reduce((sum, holder) => sum + holder.amountLocal, 0)
      ).toBeCloseTo(plan!.installment.amountLocal, 6);
      corpPaidLocal += plan!.installment.holders[0]!.amountLocal;
      corpPaidAnchor += plan!.installment.holders[0]!.amountAnchor;
      fundPaidLocal += plan!.installment.holders[1]!.amountLocal;
      fundPaidAnchor += plan!.installment.holders[1]!.amountAnchor;
      paidLocal = plan!.paidLocalAfter;
      if (plan!.completesClaim) {
        completed = true;
        break;
      }
      expect(remainingSovereignCouponLocal(bigClaim, paidLocal)).toBeCloseTo(
        bigClaim.amountLocal - paidLocal,
        4
      );
      expect(remainingSovereignCouponFraction(bigClaim, paidLocal)).toBeCloseTo(
        (bigClaim.amountLocal - paidLocal) / bigClaim.amountLocal,
        12
      );
    }

    expect(completed).toBe(true);
    expect(remainingSovereignCouponLocal(bigClaim, paidLocal)).toBe(0);
    expect(remainingSovereignCouponFraction(bigClaim, paidLocal)).toBe(0);
    expect(corpPaidLocal).toBeCloseTo(corpLocal, 4);
    expect(corpPaidAnchor).toBeCloseTo(corpLocal / rate, 6);
    expect(fundPaidLocal).toBeCloseTo(fundLocal, 6);
    expect(fundPaidAnchor).toBeCloseTo(fundLocal / rate, 8);
  });

  it("skips microscopic dust installments and returns the original claim untouched when fully funded", () => {
    const sample = claim(
      "c1",
      10,
      [
        {
          kind: "character",
          id: "ch1",
          amountLocal: 10_000_000,
          amountAnchor: 10_000_000,
          currencyCode: "USD",
          personalBalancePath: "cashOnHand",
        },
      ],
      1
    );

    expect(
      planSovereignCouponInstallment({
        claim: sample,
        alreadyPaidLocal: 0,
        availableCashLocal: MIN_PARTIAL_SOVEREIGN_COUPON_LOCAL * 0.5,
        allowPartial: true,
      })
    ).toBeNull();

    // Below 1e-6 share of a 10M claim (< 10) is skipped as dust.
    expect(
      planSovereignCouponInstallment({
        claim: sample,
        alreadyPaidLocal: 0,
        availableCashLocal: 5,
        allowPartial: true,
      })
    ).toBeNull();

    expect(
      planSovereignCouponInstallment({
        claim: sample,
        alreadyPaidLocal: 0,
        availableCashLocal: 500_000,
        allowPartial: false,
      })
    ).toBeNull();

    const full = planSovereignCouponInstallment({
      claim: sample,
      alreadyPaidLocal: 0,
      availableCashLocal: 10_000_000,
      allowPartial: true,
    });
    expect(full).toEqual({
      installment: sample,
      paidLocalAfter: 10_000_000,
      completesClaim: true,
      isPartial: false,
    });
  });
});
