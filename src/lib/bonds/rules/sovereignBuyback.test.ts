import { describe, expect, it } from "vitest";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import {
  allocateProportionalBuybackUnits,
  calculateSovereignBuybackQuote,
  computeSovereignBuybackCashFloor,
  computeSovereignBuybackTurnLimitFace,
  isSovereignBondBuybackEligible,
  SOVEREIGN_BUYBACK_CALL_PREMIUM_RATE,
  SOVEREIGN_BUYBACK_CASH_FLOOR_TURNS,
} from "./sovereignBuyback";

function baseBond() {
  return {
    issuerType: "sovereign" as const,
    matured: false,
    defaulted: false,
    maturityTurn: 60,
    totalIssued: 100 * BOND_UNIT_FACE_VALUE,
    publicFloat: 60,
    centralBankHoldings: 10,
    couponRate: 4.8,
    restructureHaircutPercent: null,
    holders: [{ units: 30 }],
  };
}

describe("sovereignBuyback rules", () => {
  it("computes the mandatory 4-turn primary spending cash floor", () => {
    expect(computeSovereignBuybackCashFloor(480_000)).toBe(
      (480_000 / 48) * SOVEREIGN_BUYBACK_CASH_FLOOR_TURNS
    );
    expect(computeSovereignBuybackCashFloor(0)).toBe(0);
    expect(computeSovereignBuybackCashFloor(-50)).toBe(0);
  });

  it("rejects non-sovereign, matured, defaulted, restructured, maturing-now, and in-flight bonds", () => {
    const bond = baseBond();
    expect(isSovereignBondBuybackEligible(bond, 10)).toEqual({
      eligible: true,
      totalUnits: 100,
    });
    expect(
      isSovereignBondBuybackEligible({ ...bond, issuerType: "corporation" }, 10).eligible
    ).toBe(false);
    expect(isSovereignBondBuybackEligible({ ...bond, matured: true }, 10).eligible).toBe(false);
    expect(isSovereignBondBuybackEligible({ ...bond, defaulted: true }, 10).eligible).toBe(false);
    expect(
      isSovereignBondBuybackEligible({ ...bond, restructureHaircutPercent: 0.25 }, 10).eligible
    ).toBe(false);
    expect(
      isSovereignBondBuybackEligible({ ...bond, sovereignMaturityClaim: { id: "x" } }, 10).eligible
    ).toBe(false);
    expect(isSovereignBondBuybackEligible({ ...bond, maturityTurn: 10 }, 10).eligible).toBe(false);
    expect(
      isSovereignBondBuybackEligible(
        { ...bond, holders: [{ units: 30, bankTreasuryTradeId: "trade-1" }] },
        10
      ).eligible
    ).toBe(false);
  });

  it("prices early call with 0.5% call premium (>4 turns left) plus 1 turn accrued coupon, and par within 4 turns", () => {
    const bond = baseBond();
    const early = calculateSovereignBuybackQuote({
      bond,
      unitsToRetire: 20,
      currentTurn: 12,
      treasuryCashLocal: 200_000,
      annualPrimarySpendingLocal: 480_000,
      totalNationalDebtLocal: 400_000,
      ratioGdpLocal: 500_000,
    });
    expect(early.ok).toBe(true);
    if (!early.ok) return;

    // 4.8% annual / 48 turns = 0.1% per turn = 1.00 local per 1,000 unit.
    // Call premium = 0.5% = 5.00 local per 1,000 unit.
    expect(early.quote.callPremiumRate).toBe(SOVEREIGN_BUYBACK_CALL_PREMIUM_RATE);
    expect(early.quote.callPremiumPerUnit).toBe(5);
    expect(early.quote.accruedCouponPerUnit).toBe(1);
    expect(early.quote.pricePerUnit).toBe(1_006);
    expect(early.quote.totalCashCostLocal).toBe(20_120);
    expect(early.quote.retiredFaceLocal).toBe(20_000);
    expect(early.quote.annualInterestSavingsLocal).toBe(960);
    expect(early.quote.remainingInterestSavingsLocal).toBe(960);
    expect(early.quote.cashFloorLocal).toBe(40_000);
    expect(early.quote.postBuybackCashLocal).toBe(179_880);
    expect(early.quote.postBuybackDebtLocal).toBe(380_000);
    expect(early.quote.currentDebtToGdp).toBeCloseTo(0.8);
    expect(early.quote.postBuybackDebtToGdp).toBeCloseTo(0.76);

    const nearMaturity = calculateSovereignBuybackQuote({
      bond,
      unitsToRetire: 10,
      currentTurn: 57,
      treasuryCashLocal: 200_000,
      annualPrimarySpendingLocal: 480_000,
      totalNationalDebtLocal: 400_000,
      ratioGdpLocal: 500_000,
    });
    expect(nearMaturity.ok).toBe(true);
    if (!nearMaturity.ok) return;
    expect(nearMaturity.quote.callPremiumRate).toBe(0);
    expect(nearMaturity.quote.pricePerUnit).toBe(1_001);
  });

  it("blocks buybacks that breach the 4-turn operating reserve cash floor", () => {
    const result = calculateSovereignBuybackQuote({
      bond: baseBond(),
      unitsToRetire: 20,
      currentTurn: 12,
      treasuryCashLocal: 55_000,
      annualPrimarySpendingLocal: 480_000, // floor = 40,000 -> max spendable = 15,000
      totalNationalDebtLocal: 400_000,
      ratioGdpLocal: 500_000,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("reserve floor");
  });

  it("enforces the 25% per-turn debt retirement cap across multiple buybacks", () => {
    expect(computeSovereignBuybackTurnLimitFace(400_000)).toBe(100_000);
    const result = calculateSovereignBuybackQuote({
      bond: baseBond(),
      unitsToRetire: 40, // 40,000 face
      currentTurn: 12,
      treasuryCashLocal: 500_000,
      annualPrimarySpendingLocal: 120_000,
      totalNationalDebtLocal: 400_000, // cap = 100,000
      ratioGdpLocal: 500_000,
      alreadyRetiredFaceThisTurn: 70_000, // only 30,000 left
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("25%");
  });

  it("allocates integer units proportionally with exact conservation", () => {
    const allocated = allocateProportionalBuybackUnits(
      [
        { id: "pool", units: 60 },
        { id: "cb", units: 10 },
        { id: "h1", units: 17 },
        { id: "h2", units: 13 },
      ],
      33
    );

    const retiredSum = allocated.reduce((sum, item) => sum + item.retiredUnits, 0);
    expect(retiredSum).toBe(33);
    for (const item of allocated) {
      expect(Number.isSafeInteger(item.retiredUnits)).toBe(true);
      expect(item.retiredUnits).toBeGreaterThanOrEqual(0);
      expect(item.retiredUnits).toBeLessThanOrEqual(item.availableUnits);
      expect(item.remainingUnits).toBe(item.availableUnits - item.retiredUnits);
    }

    const full = allocateProportionalBuybackUnits(
      [
        { id: "pool", units: 60 },
        { id: "h1", units: 40 },
      ],
      100
    );
    expect(full.every((item) => item.remainingUnits === 0)).toBe(true);
  });
});
