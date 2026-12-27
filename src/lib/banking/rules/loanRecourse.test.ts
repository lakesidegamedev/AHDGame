import { describe, expect, it } from "vitest";
import {
  LOAN_DEFAULT_CREDIT_PENALTY_TURNS,
  LOAN_RESTRUCTURE_EXTRA_TURNS,
  borrowerCreditFlag,
  decideLoanAction,
  isLoanDefaultPenaltyActive,
  isRepayableLoanStatus,
} from "./loanRecourse";

describe("loanRecourse rules", () => {
  it("evaluates active credit penalties and credit flags accurately", () => {
    expect(isLoanDefaultPenaltyActive(undefined, 100)).toBe(false);
    expect(isLoanDefaultPenaltyActive({ loanDefaultCreditPenaltyUntilTurn: 100 }, 100)).toBe(false);
    expect(isLoanDefaultPenaltyActive({ loanDefaultCreditPenaltyUntilTurn: 150 }, 100)).toBe(true);
    expect(
      borrowerCreditFlag({ loanDefaultCreditPenaltyUntilTurn: 196, loanDefaultCount: 2 }, 100)
    ).toEqual({
      active: true,
      penaltyUntilTurn: 196,
      defaultCount: 2,
    });
    expect(
      borrowerCreditFlag({ loanDefaultCreditPenaltyUntilTurn: 80, loanDefaultCount: 1 }, 100)
    ).toEqual({
      active: false,
      penaltyUntilTurn: null,
      defaultCount: 1,
    });
    expect(LOAN_DEFAULT_CREDIT_PENALTY_TURNS).toBe(96);
  });

  it("allows repayment on current, arrears, and defaulted loans only", () => {
    expect(isRepayableLoanStatus("current")).toBe(true);
    expect(isRepayableLoanStatus("arrears")).toBe(true);
    expect(isRepayableLoanStatus("defaulted")).toBe(true);
    expect(isRepayableLoanStatus("pending")).toBe(false);
    expect(isRepayableLoanStatus("written_off")).toBe(false);
    expect(isRepayableLoanStatus("repaid")).toBe(false);
  });

  it("restructures arrears and defaulted loans with extended term", () => {
    const resArrears = decideLoanAction(
      {
        status: "arrears",
        outstanding: 5_000,
        termTurns: 24,
        originatedTurn: 10,
        borrowerType: "corporation",
      },
      "restructure",
      20
    );
    expect(resArrears).toEqual({
      ok: true,
      nextStatus: "current",
      set: {
        status: "current",
        arrearsTurns: 0,
        termTurns: 24 + LOAN_RESTRUCTURE_EXTRA_TURNS,
        restructuredAtTurn: 20,
      },
      totalLoansDelta: 0,
      checkPenaltyClear: false,
    });

    const resDefaulted = decideLoanAction(
      {
        status: "defaulted",
        outstanding: 5_000,
        termTurns: 12,
        originatedTurn: 10,
        borrowerType: "character",
      },
      "restructure",
      40
    );
    expect(resDefaulted.ok).toBe(false);

    const resCapped = decideLoanAction(
      {
        status: "arrears",
        outstanding: 5_000,
        termTurns: 110,
        originatedTurn: 10,
        borrowerType: "corporation",
      },
      "restructure",
      20
    );
    expect(resCapped).toMatchObject({
      ok: true,
      nextStatus: "current",
      set: { termTurns: 120 },
      totalLoansDelta: 0,
      checkPenaltyClear: false,
    });
  });

  it("writes off and forgives loans without double-subtracting defaulted balances from totalLoans", () => {
    const woDefaulted = decideLoanAction(
      {
        status: "defaulted",
        outstanding: 10_000,
        termTurns: 48,
        originatedTurn: 1,
        borrowerType: "corporation",
      },
      "write_off",
      60
    );
    expect(woDefaulted).toMatchObject({
      ok: true,
      nextStatus: "written_off",
      totalLoansDelta: 0,
      checkPenaltyClear: false,
      set: { outstanding: 0, writtenOffAmount: 10_000, writtenOffAtTurn: 60 },
    });

    const forgiveArrears = decideLoanAction(
      {
        status: "arrears",
        outstanding: 3_000,
        termTurns: 48,
        originatedTurn: 1,
        borrowerType: "character",
      },
      "forgive",
      60
    );
    expect(forgiveArrears).toMatchObject({
      ok: true,
      nextStatus: "repaid",
      totalLoansDelta: -3_000,
      checkPenaltyClear: false,
    });
  });
});
