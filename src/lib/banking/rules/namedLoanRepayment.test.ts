import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { legsNet } from "./invariants";
import { decideNamedLoanRepayment } from "./namedLoanRepayment";
import {
  clampAutoUpstreamPercent,
  computeAutoUpstreamAmount,
  unbookedNamedLoanOriginationFees,
} from "./namedOriginationFees";

const LOAN_ID = new ObjectId();
const BANK_ID = new ObjectId();
const BORROWER_ID = new ObjectId();

const vault = {
  collection: "corporations",
  filter: { _id: { $oid: BANK_ID.toHexString() } },
  path: "bankCharter.cashReserves",
  note: "early repayment reaches the lending bank",
};

function makeLoan(overrides: Partial<Parameters<typeof decideNamedLoanRepayment>[0]["loan"]> = {}) {
  return {
    _id: LOAN_ID,
    bankCorporationId: BANK_ID,
    borrowerType: "corporation" as const,
    borrowerId: BORROWER_ID,
    currency: "USD" as const,
    outstanding: 100_000,
    unpaidInterest: 0,
    status: "current" as const,
    arrearsTurns: 0,
    charteredTurn: 1,
    ...overrides,
  };
}

describe("decideNamedLoanRepayment", () => {
  it("applies partial principal repayment with a balanced 2-leg transition", () => {
    const res = decideNamedLoanRepayment({
      loan: makeLoan(),
      amount: 25_000,
      borrowerAvailable: 50_000,
      turn: 105,
      creditTarget: vault,
      commandId: "cmd-1",
    });
    expect(res.allowed).toBe(true);
    if (!res.allowed) return;
    expect(res.decision).toMatchObject({
      payment: 25_000,
      interestPaid: 0,
      principalPaid: 25_000,
      nextOutstanding: 75_000,
      nextUnpaidInterest: 0,
      status: "current",
      totalLoansDelta: -25_000,
    });
    expect(Math.abs(legsNet(res.transition.legs))).toBeLessThan(1e-9);
    expect(res.transition.projections).toHaveLength(2);
  });

  it("settles carried unpaid arrears interest before principal without resetting the arrears clock on partial repayment", () => {
    const res = decideNamedLoanRepayment({
      loan: makeLoan({ status: "arrears", arrearsTurns: 3, unpaidInterest: 1_200 }),
      amount: 11_200,
      borrowerAvailable: 20_000,
      turn: 105,
      creditTarget: vault,
      commandId: "cmd-2",
    });
    expect(res.allowed).toBe(true);
    if (!res.allowed) return;
    expect(res.decision).toMatchObject({
      payment: 11_200,
      interestPaid: 1_200,
      principalPaid: 10_000,
      nextOutstanding: 90_000,
      nextUnpaidInterest: 0,
      status: "arrears",
      arrearsTurns: 3,
      totalLoansDelta: -10_000,
    });
    expect(res.transition.legs[0].inc).toEqual({ "bankLoanInterestPaidByTurn.105": 1_200 });
  });

  it("does not allow a trivial voluntary repayment to reset arrears when unpaidInterest is already zero", () => {
    const res = decideNamedLoanRepayment({
      loan: makeLoan({ status: "arrears", arrearsTurns: 6, unpaidInterest: 0 }),
      amount: 0.01,
      borrowerAvailable: 1_000,
      turn: 105,
      creditTarget: vault,
      commandId: "cmd-trivial",
    });
    expect(res.allowed).toBe(true);
    if (!res.allowed) return;
    expect(res.decision).toMatchObject({
      payment: 0.01,
      interestPaid: 0,
      principalPaid: 0.01,
      status: "arrears",
      arrearsTurns: 6,
    });
  });

  it("clears arrears and resets arrearsTurns when an arrears loan is paid off in full", () => {
    const res = decideNamedLoanRepayment({
      loan: makeLoan({
        status: "arrears",
        arrearsTurns: 5,
        outstanding: 20_000,
        unpaidInterest: 400,
      }),
      amount: 20_400,
      borrowerAvailable: 50_000,
      turn: 105,
      creditTarget: vault,
      commandId: "cmd-full-arrears",
    });
    expect(res.allowed).toBe(true);
    if (!res.allowed) return;
    expect(res.decision).toMatchObject({
      payment: 20_400,
      interestPaid: 400,
      principalPaid: 20_000,
      nextOutstanding: 0,
      nextUnpaidInterest: 0,
      status: "repaid",
      arrearsTurns: 0,
    });
  });

  it("caps payment at total payoff, marks repaid, and releases construction pledge", () => {
    const sectorId = new ObjectId();
    const res = decideNamedLoanRepayment({
      loan: makeLoan({
        outstanding: 50_000,
        unpaidInterest: 500,
        constructionCollateral: {
          claimId: "claim-1",
          sectorId,
          quotedCostLocal: 50_000,
          constructionCostLocal: 50_000,
        },
      }),
      amount: 999_999,
      borrowerAvailable: 100_000,
      turn: 110,
      creditTarget: vault,
      commandId: "cmd-3",
    });
    expect(res.allowed).toBe(true);
    if (!res.allowed) return;
    expect(res.decision).toMatchObject({
      payment: 50_500,
      interestPaid: 500,
      principalPaid: 50_000,
      nextOutstanding: 0,
      nextUnpaidInterest: 0,
      status: "repaid",
    });
    expect(
      res.transition.projections.find((p) => p.collection === "corporateSectors")
    ).toMatchObject({
      collection: "corporateSectors",
      update: { $set: { "constructionFinancing.status": "released" } },
    });
  });

  it("rejects when borrower has insufficient cash", () => {
    const res = decideNamedLoanRepayment({
      loan: makeLoan(),
      amount: 25_000,
      borrowerAvailable: 10_000,
      turn: 105,
      creditTarget: vault,
      commandId: "cmd-4",
    });
    expect(res.allowed).toBe(false);
  });

  it("does not double-subtract totalLoans when voluntarily repaying a defaulted loan", () => {
    const res = decideNamedLoanRepayment({
      loan: makeLoan({ status: "defaulted", outstanding: 40_000, unpaidInterest: 0 }),
      amount: 40_000,
      borrowerAvailable: 50_000,
      turn: 115,
      creditTarget: vault,
      commandId: "cmd-default-repay",
    });
    expect(res.allowed).toBe(true);
    if (!res.allowed) return;
    expect(res.decision).toMatchObject({
      principalPaid: 40_000,
      nextOutstanding: 0,
      status: "repaid",
      totalLoansDelta: 0,
    });
    expect(res.transition.projections.find((p) => p.collection === "corporations")).toBeUndefined();
  });

  it("guards bankLoans projection on observed status, outstanding, unpaidInterest, and lockOwner", () => {
    const withoutUnpaidField = decideNamedLoanRepayment({
      loan: makeLoan({ unpaidInterest: undefined }),
      amount: 10_000,
      borrowerAvailable: 50_000,
      turn: 105,
      creditTarget: vault,
      commandId: "cmd-5",
      lockOwner: "loan-early-repay:test:105:cmd-5",
    });
    expect(withoutUnpaidField.allowed).toBe(true);
    if (!withoutUnpaidField.allowed) return;
    expect(withoutUnpaidField.transition.projections[0].filter).toEqual({
      _id: { $oid: LOAN_ID.toHexString() },
      status: "current",
      outstanding: 100_000,
      unpaidInterest: { $exists: false },
      constructionSettlementOwner: "loan-early-repay:test:105:cmd-5",
    });

    const withUnpaidField = decideNamedLoanRepayment({
      loan: makeLoan({ status: "arrears", outstanding: 80_000, unpaidInterest: 450 }),
      amount: 10_000,
      borrowerAvailable: 50_000,
      turn: 105,
      creditTarget: vault,
      commandId: "cmd-6",
      lockOwner: "loan-early-repay:test:105:cmd-6",
    });
    expect(withUnpaidField.allowed).toBe(true);
    if (!withUnpaidField.allowed) return;
    expect(withUnpaidField.transition.projections[0].filter).toEqual({
      _id: { $oid: LOAN_ID.toHexString() },
      status: "arrears",
      outstanding: 80_000,
      unpaidInterest: 450,
      constructionSettlementOwner: "loan-early-repay:test:105:cmd-6",
    });
  });
});

describe("named origination fee booking & auto-upstream math", () => {
  it("tracks unbooked named-loan origination fees delta safely", () => {
    expect(unbookedNamedLoanOriginationFees({})).toBe(0);
    expect(
      unbookedNamedLoanOriginationFees({
        namedLoanOriginationFeesPaidLifetime: 12_500,
        namedLoanOriginationFeesBookedLifetime: 2_500,
      })
    ).toBe(10_000);
    expect(
      unbookedNamedLoanOriginationFees({
        namedLoanOriginationFeesPaidLifetime: 1_000,
        namedLoanOriginationFeesBookedLifetime: 5_000,
      })
    ).toBe(0);
  });

  it("clamps auto-upstream percentage and caps sweep at distributable surplus", () => {
    expect(clampAutoUpstreamPercent(-5)).toBe(0);
    expect(clampAutoUpstreamPercent(150)).toBe(100);
    expect(clampAutoUpstreamPercent(49.6)).toBe(50);

    expect(
      computeAutoUpstreamAmount({
        bankingIncome: 100_000,
        autoUpstreamPercent: 50,
        distributable: 200_000,
      })
    ).toBe(50_000);
    expect(
      computeAutoUpstreamAmount({
        bankingIncome: 100_000,
        autoUpstreamPercent: 80,
        distributable: 30_000,
      })
    ).toBe(30_000);
    expect(
      computeAutoUpstreamAmount({
        bankingIncome: -5_000,
        autoUpstreamPercent: 100,
        distributable: 500_000,
      })
    ).toBe(0);
  });
});
