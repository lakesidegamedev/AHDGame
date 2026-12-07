import { describe, expect, it } from "vitest";
import { fundsApprovalsComplete, type FundsApprovalState } from "./fundsApprovals";

const base: FundsApprovalState = {
  type: "request",
  mode: "single",
  proposerId: "p",
  officerApprovals: [],
  votePassed: false,
};
describe("funds approvals", () => {
  it("preserves legacy approvals", () => {
    expect(fundsApprovalsComplete(base)).toBe(false);
    expect(fundsApprovalsComplete({ ...base, officerApprovals: ["a"] })).toBe(true);
    expect(fundsApprovalsComplete({ ...base, mode: "double", officerApprovals: ["a", "a"] })).toBe(
      false
    );
    expect(fundsApprovalsComplete({ ...base, mode: "double", officerApprovals: ["a", "b"] })).toBe(
      true
    );
  });
  it("permits a qualifying committee signature or vote in single mode", () => {
    expect(
      fundsApprovalsComplete({ ...base, method: "leadership_or_committee", policyApproverId: "c" })
    ).toBe(true);
    expect(fundsApprovalsComplete({ ...base, method: "committee_vote", votePassed: true })).toBe(
      true
    );
    expect(
      fundsApprovalsComplete({ ...base, method: "committee_vote", policyApproverId: "p" })
    ).toBe(false);
    expect(fundsApprovalsComplete({ ...base, method: "leadership", votePassed: true })).toBe(false);
  });
  it("retains two officers in double mode even after the policy approval", () => {
    const state = {
      ...base,
      mode: "double" as const,
      method: "committee_vote" as const,
      votePassed: true,
    };
    expect(fundsApprovalsComplete({ ...state, officerApprovals: ["a"] })).toBe(false);
    expect(fundsApprovalsComplete({ ...state, officerApprovals: ["a", "b"] })).toBe(true);
  });
  it("keeps the initiating officer for sends and rejects their own extra signoff", () => {
    const state = {
      ...base,
      type: "send" as const,
      method: "leadership" as const,
      officerApprovals: ["p"],
    };
    expect(fundsApprovalsComplete({ ...state, policyApproverId: "p" })).toBe(false);
    expect(fundsApprovalsComplete({ ...state, policyApproverId: "other" })).toBe(true);
  });
});
