import { describe, expect, it } from "vitest";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";
import {
  FLOAT_POOL_LOW_PAYOUT_SHARE,
  FLOAT_POOL_MID_PAYOUT_SHARE,
  floatPoolYieldPayoutShare,
  planFloatIncomeToHouseholds,
  splitLocalAcrossHouseholds,
} from "./floatIncomeDistributionRules";

describe("floatIncomeDistributionRules", () => {
  it("protects pool secondary liquidity when cash sits below target", () => {
    expect(floatPoolYieldPayoutShare(1000, 1000)).toBe(1);
    expect(floatPoolYieldPayoutShare(1500, 1000)).toBe(1);
    expect(floatPoolYieldPayoutShare(700, 1000)).toBe(FLOAT_POOL_MID_PAYOUT_SHARE);
    expect(floatPoolYieldPayoutShare(300, 1000)).toBe(FLOAT_POOL_LOW_PAYOUT_SHARE);
    expect(floatPoolYieldPayoutShare(0, 1000)).toBe(0);
    expect(floatPoolYieldPayoutShare(500, 0)).toBe(1);
  });

  it("splits payouts proportionally with exact cent conservation", () => {
    const credits = splitLocalAcrossHouseholds(100, [
      { walletId: "h:a", stateId: "a", countryId: "US", currencyCode: "USD", weight: 1 },
      { walletId: "h:b", stateId: "b", countryId: "US", currencyCode: "USD", weight: 1 },
      { walletId: "h:c", stateId: "c", countryId: "US", currencyCode: "USD", weight: 1 },
    ]);
    const sum = credits.reduce((s, c) => s + c.amountLocal, 0);
    expect(Math.round(sum * 100) / 100).toBe(100);
    expect(credits).toHaveLength(3);
  });

  it("routes only newly collected float dividends and plant-scaled bond coupons without sweeping macro pool targets", () => {
    const plan = planFloatIncomeToHouseholds({
      equityPools: [
        {
          currencyCode: "USD",
          cashLocal: 1_500_000_000_000, // $1.5T macro pool sitting 3x above target
          targetCashLocal: 500_000_000_000,
          newDividendsLocal: 40_000,
        },
      ],
      bondPools: [
        {
          currencyCode: "USD",
          cashLocal: 1_200_000_000_000,
          targetCashLocal: 400_000_000_000,
          newCorporateCouponsLocal: 25_000,
          newSovereignCouponsLocal: 100_000,
          sovereignPlantShare: 0.2,
        },
      ],
      recipients: [
        { walletId: "h:ca", stateId: "ca", countryId: "US", currencyCode: "USD", weight: 60 },
        { walletId: "h:tx", stateId: "tx", countryId: "US", currencyCode: "USD", weight: 40 },
      ],
    });

    expect(plan.transfers).toHaveLength(2);
    const eq = plan.transfers.find((t) => t.poolKind === "equity")!;
    const bd = plan.transfers.find((t) => t.poolKind === "bond")!;

    // Zero macro balance sweep even when cash sits 3x above targetCashLocal!
    expect(eq.totalDebitLocal).toBe(40_000);
    expect(eq.equityDividendsLocal).toBe(40_000);
    expect(eq.excessSweepLocal).toBe(0);
    expect(eq.credits.reduce((s, c) => s + c.amountLocal, 0)).toBe(40_000);

    // Bond pool pays only new corporate coupons (25k) + plant-scaled sovereign coupons (20k), 0 macro sweep.
    expect(bd.corporateBondCouponsLocal).toBe(25_000);
    expect(bd.sovereignBondCouponsLocal).toBe(20_000);
    expect(bd.excessSweepLocal).toBe(0);
    expect(bd.totalDebitLocal).toBe(45_000);
    expect(bd.credits.reduce((s, c) => s + c.amountLocal, 0)).toBe(45_000);
  });

  it("enforces both actual pool cash and plant-scale maxPayoutLocal safety caps", () => {
    const plan = planFloatIncomeToHouseholds({
      equityPools: [
        {
          currencyCode: "USD",
          cashLocal: 500,
          targetCashLocal: 0,
          newDividendsLocal: 10_000,
        },
      ],
      bondPools: [
        {
          currencyCode: "USD",
          cashLocal: 1_000_000,
          targetCashLocal: 500_000,
          newCorporateCouponsLocal: 200_000,
          newSovereignCouponsLocal: 0,
          sovereignPlantShare: 0.1,
          maxPayoutLocal: 15_000,
        },
      ],
      recipients: [
        { walletId: "h:ny", stateId: "ny", countryId: "US", currencyCode: "USD", weight: 1 },
      ],
    });
    const eq = plan.transfers.find((t) => t.poolKind === "equity")!;
    const bd = plan.transfers.find((t) => t.poolKind === "bond")!;
    expect(eq.totalDebitLocal).toBe(500);
    expect(bd.totalDebitLocal).toBe(15_000);
  });

  it("quotes payouts on both pool types that can actually be debited from a large balance", () => {
    const cashLocal = 100_000_000_000_000;
    const yieldLocal = 6_437.49;
    const plan = planFloatIncomeToHouseholds({
      equityPools: [
        { currencyCode: "EUR", cashLocal, targetCashLocal: 0, newDividendsLocal: yieldLocal },
      ],
      bondPools: [
        {
          currencyCode: "EUR",
          cashLocal,
          targetCashLocal: 0,
          newCorporateCouponsLocal: yieldLocal,
          newSovereignCouponsLocal: 0,
          sovereignPlantShare: 0,
        },
      ],
      recipients: [
        { walletId: "h:a", stateId: "a", countryId: "DE", currencyCode: "EUR", weight: 3 },
        { walletId: "h:b", stateId: "b", countryId: "DE", currencyCode: "EUR", weight: 1 },
      ],
    });
    expect(plan.transfers).toHaveLength(2);
    for (const transfer of plan.transfers) {
      expect(transfer.totalDebitLocal).toBeGreaterThan(yieldLocal - 0.25);
      expect(transfer.totalDebitLocal).toBeLessThanOrEqual(yieldLocal);
      expect(cashDeltaIsRepresented(cashLocal, -transfer.totalDebitLocal)).toBe(true);
      expect(
        Math.round(transfer.credits.reduce((sum, credit) => sum + credit.amountLocal, 0) * 100) /
          100
      ).toBe(transfer.totalDebitLocal);
    }
  });
});
