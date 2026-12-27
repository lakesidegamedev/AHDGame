import { describe, expect, it } from "vitest";
import {
  SOVEREIGN_EARLY_CALL_MAX_BONDS_PER_COUNTRY,
  selectEarlyCallSovereignBonds,
  type SovereignEarlyCallCandidate,
} from "./sovereignEarlyCall";

function bond(
  overrides: Partial<SovereignEarlyCallCandidate> & { id: string }
): SovereignEarlyCallCandidate {
  return {
    totalIssued: 50,
    couponRate: 10,
    issuedAtTurn: 100,
    maturityTurn: 1000,
    matured: false,
    defaulted: false,
    hasMaturityClaim: false,
    restructureHaircutPercent: null,
    ...overrides,
  };
}

describe("selectEarlyCallSovereignBonds", () => {
  it("calls highest-coupon seasoned bonds when excess cash exceeds 50% of GDP, capped per turn", () => {
    const picked = selectEarlyCallSovereignBonds({
      turn: 500,
      availableCashLocal: 800,
      dueMaturityCashLocal: 100,
      annualGdpLocal: 1000,
      marginalCouponRate: 12,
      revenue: { total: 200 },
      spending: { total: 200 },
      candidates: [
        bond({ id: "b1", couponRate: 8, totalIssued: 100 }),
        bond({ id: "b2", couponRate: 12.5, totalIssued: 100, maturityTurn: 1200 }),
        bond({ id: "b3", couponRate: 11, totalIssued: 100 }),
        bond({ id: "b4", couponRate: 12.5, totalIssued: 100, maturityTurn: 1500 }),
      ],
    });
    expect(SOVEREIGN_EARLY_CALL_MAX_BONDS_PER_COUNTRY).toBe(2);
    expect(picked).toEqual(["b4", "b2"]);
  });

  it("enforces the +1pp rate spread when free cash is between 25% and 50% of GDP", () => {
    const picked = selectEarlyCallSovereignBonds({
      turn: 500,
      availableCashLocal: 400,
      dueMaturityCashLocal: 0,
      annualGdpLocal: 1000,
      marginalCouponRate: 6,
      revenue: { total: 200 },
      spending: { total: 200 },
      candidates: [
        bond({ id: "narrow", couponRate: 6.9, totalIssued: 50 }),
        bond({ id: "wide", couponRate: 7.0, totalIssued: 50 }),
      ],
    });
    expect(picked).toEqual(["wide"]);
  });

  it("reserves bank claims, due maturities, quarterly deficit and the 25% GDP floor", () => {
    const picked = selectEarlyCallSovereignBonds({
      turn: 500,
      availableCashLocal: 600,
      bankSovereignClaims: [{ amountLocal: 100 }],
      dueMaturityCashLocal: 100,
      annualGdpLocal: 1000,
      marginalCouponRate: 5,
      revenue: { total: 100 },
      spending: { total: 300 }, // 50 quarterly deficit -> 100 left above 250 floor
      candidates: [
        bond({ id: "too-big", couponRate: 14, totalIssued: 120 }),
        bond({ id: "fits", couponRate: 9, totalIssued: 90 }),
      ],
    });
    expect(picked).toEqual(["fits"]);
  });

  it("skips young, near-maturity, claimed, defaulted, matured, haircut and IMF-bailout bonds", () => {
    const candidates = [
      bond({ id: "young", issuedAtTurn: 450 }),
      bond({ id: "near-maturity", maturityTurn: 540 }),
      bond({ id: "claimed", hasMaturityClaim: true }),
      bond({ id: "defaulted", defaulted: true }),
      bond({ id: "matured", matured: true }),
      bond({ id: "haircut", restructureHaircutPercent: 20 }),
    ];
    expect(
      selectEarlyCallSovereignBonds({
        turn: 500,
        availableCashLocal: 2000,
        dueMaturityCashLocal: 0,
        annualGdpLocal: 1000,
        marginalCouponRate: 4,
        candidates,
      })
    ).toEqual([]);

    expect(
      selectEarlyCallSovereignBonds({
        turn: 500,
        availableCashLocal: 2000,
        dueMaturityCashLocal: 0,
        annualGdpLocal: 1000,
        marginalCouponRate: 4,
        imfBailoutActive: true,
        candidates: [bond({ id: "valid" })],
      })
    ).toEqual([]);
  });
});
