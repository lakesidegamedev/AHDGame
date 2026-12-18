import { describe, expect, it } from "vitest";
import { ANNUAL_APPROPRIATION_REDUCTION_LINE } from "@/lib/budget/rules/annualAppropriations";
import {
  buildNonDepartmentPrimarySpendingClaim,
  nonDepartmentSpendingClaimId,
} from "./nonDepartmentSpending";

describe("buildNonDepartmentPrimarySpendingClaim", () => {
  it("returns null when spending is absent and there are no prior arrears", () => {
    expect(
      buildNonDepartmentPrimarySpendingClaim({
        countryId: "US",
        turn: 2,
        unconstrainedCabinetClaimsTotal: 10,
      })
    ).toBeNull();
  });

  it("retains a zero-amount claim when prior arrears exist without budget spending", () => {
    expect(
      buildNonDepartmentPrimarySpendingClaim({
        countryId: "US",
        turn: 2,
        unconstrainedCabinetClaimsTotal: 10,
        priorArrears: 5,
      })
    ).toEqual({
      id: nonDepartmentSpendingClaimId("US"),
      category: "existing",
      amount: 0,
    });
  });

  it("claims primary spending above unconstrained Cabinet baseline while excluding debt interest", () => {
    const claim = buildNonDepartmentPrimarySpendingClaim({
      countryId: "US",
      turn: 10,
      spending: {
        total: 1_920,
        debtInterest: 480,
      },
      unconstrainedCabinetClaimsTotal: 10,
    });
    // Primary annual = 1_440 -> 30/turn; minus 10 baseline Cabinet = 20/turn.
    expect(claim).toEqual({
      id: "US:non_department_spending",
      category: "existing",
      amount: 20,
    });
  });

  it("does not double-subtract annual appropriation reductions already removed from department claims", () => {
    const claim = buildNonDepartmentPrimarySpendingClaim({
      countryId: "US",
      turn: 10,
      spending: {
        total: 1_200,
        debtInterest: 0,
        byCategory: {
          [ANNUAL_APPROPRIATION_REDUCTION_LINE]: -240,
        },
      },
      unconstrainedCabinetClaimsTotal: 10,
    });
    // Unreduced primary annual = 1_200 + 240 = 1_440 -> 30/turn; minus 10 baseline = 20/turn.
    // Paired with a department claim cut from 10 to 5, total paid is 25/turn = 1_200/48.
    expect(claim).toEqual({
      id: "US:non_department_spending",
      category: "existing",
      amount: 20,
    });
  });

  it("restores base spending once financial crisis austerity expires", () => {
    const claim = buildNonDepartmentPrimarySpendingClaim({
      countryId: "US",
      turn: 50,
      spending: { total: 480, debtInterest: 0 },
      financialCrisisAusterityUntilTurn: 50,
      financialCrisisAusterityBaseSpending: { total: 960, debtInterest: 0 },
      unconstrainedCabinetClaimsTotal: 10,
    });
    expect(claim).toEqual({
      id: "US:non_department_spending",
      category: "existing",
      amount: 10,
    });
  });
});
