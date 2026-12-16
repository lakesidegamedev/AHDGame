import { describe, expect, it } from "vitest";
import {
  assessPresidentialRatification,
  requiredRatifyingStates,
  usPresidentialMethodAtOpening,
  type RatifiedUsPresidentialAmendment,
} from "./presidentialAmendment";
import { decideNationalUsPresident } from "./presidentialAmendmentResult";

describe("US presidential amendments", () => {
  it("uses the Electoral College until the next race opens after ratification", () => {
    const amendment: RatifiedUsPresidentialAmendment = {
      proposalId: "amendment",
      method: "national_runoff",
      ratifiedTurn: 200,
    };
    expect(usPresidentialMethodAtOpening(undefined, 201)).toBe("electoral_college");
    expect(usPresidentialMethodAtOpening(amendment, 199)).toBe("electoral_college");
    expect(usPresidentialMethodAtOpening(amendment, 200)).toBe("electoral_college");
    expect(usPresidentialMethodAtOpening(amendment, 201)).toBe("national_runoff");
  });

  it("requires three-quarters of the eligible states, rounded up", () => {
    expect(requiredRatifyingStates(48)).toBe(36);
    expect(requiredRatifyingStates(49)).toBe(37);
    expect(requiredRatifyingStates(50)).toBe(38);
    expect(requiredRatifyingStates(51)).toBe(39);
  });

  it("counts one vote per eligible state and records ratification once the threshold is met", () => {
    const states = new Set(["NY", "CA", "PA", "RI"]);
    expect(assessPresidentialRatification(states, { CA: "approved", DC: "approved" })).toEqual({
      status: "pending",
      required: 3,
      approved: 1,
      rejected: 0,
      pending: 3,
    });
    expect(
      assessPresidentialRatification(states, { CA: "approved", RI: "approved", PA: "approved" })
    ).toMatchObject({ status: "ratified", approved: 3, pending: 1 });
    expect(
      assessPresidentialRatification(states, { NY: "rejected", PA: "rejected" })
    ).toMatchObject({
      status: "failed",
      rejected: 2,
      pending: 2,
    });
    expect(assessPresidentialRatification(new Set(), {})).toMatchObject({ status: "failed" });
  });

  it("elects a plurality winner or opens a runoff according to the frozen method", () => {
    const votes = { a: 40, b: 35, c: 25 };
    expect(decideNationalUsPresident("national_plurality", 1, votes)).toEqual({
      outcome: "won",
      winnerId: "a",
    });
    expect(decideNationalUsPresident("national_runoff", 1, votes)).toEqual({
      outcome: "runoff",
      finalistIds: ["a", "b"],
    });
    expect(decideNationalUsPresident("national_runoff", 2, { a: 49, b: 51 })).toEqual({
      outcome: "won",
      winnerId: "b",
    });
  });
});
