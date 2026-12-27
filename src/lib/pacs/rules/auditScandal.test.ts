import { describe, expect, it } from "vitest";
import { computeAuditApprovalPenalty, evaluateAuditScandal } from "./auditScandal";

describe("auditScandal rules", () => {
  it("returns null when the threshold was not crossed or the group was already restricted", () => {
    expect(
      evaluateAuditScandal({
        groupName: "Test PAC",
        wasAlreadyRestricted: false,
        restrictedUntilTurn: null,
        currentTurn: 10,
        treasuryAfterSpend: 10_000,
        maxFineLocal: 5_000,
        scrutinyAfterAction: 58,
        scrutinyThreshold: 60,
      })
    ).toBeNull();

    expect(
      evaluateAuditScandal({
        groupName: "Test PAC",
        wasAlreadyRestricted: true,
        restrictedUntilTurn: 34,
        currentTurn: 10,
        treasuryAfterSpend: 10_000,
        maxFineLocal: 5_000,
        scrutinyAfterAction: 70,
        scrutinyThreshold: 60,
      })
    ).toBeNull();
  });

  it("computes bounded approval penalty between -2 and -4", () => {
    expect(computeAuditApprovalPenalty(60, 60)).toBe(-2);
    expect(computeAuditApprovalPenalty(64, 60)).toBe(-2);
    expect(computeAuditApprovalPenalty(65, 60)).toBe(-3);
    expect(computeAuditApprovalPenalty(74, 60)).toBe(-3);
    expect(computeAuditApprovalPenalty(75, 60)).toBe(-4);
    expect(computeAuditApprovalPenalty(100, 60)).toBe(-4);
  });

  it("computes bounded treasury fine, approval penalty, and news headline on threshold crossing", () => {
    const plan = evaluateAuditScandal({
      groupName: "Freedom Fund",
      wasAlreadyRestricted: false,
      restrictedUntilTurn: 34,
      currentTurn: 10,
      treasuryAfterSpend: 20_000,
      maxFineLocal: 5_000,
      scrutinyAfterAction: 66,
      scrutinyThreshold: 60,
    });

    expect(plan).not.toBeNull();
    expect(plan?.fineAmount).toBe(2_000);
    expect(plan?.approvalPenalty).toBe(-3);
    expect(plan?.restrictionTurns).toBe(24);
    expect(plan?.headline).toContain("Freedom Fund");
    expect(plan?.headline).toContain("34");
    expect(plan?.headline).toContain("2,000");

    const capped = evaluateAuditScandal({
      groupName: "Mega PAC",
      wasAlreadyRestricted: false,
      restrictedUntilTurn: 34,
      currentTurn: 10,
      treasuryAfterSpend: 500_000,
      maxFineLocal: 5_000,
      scrutinyAfterAction: 80,
      scrutinyThreshold: 60,
    });
    expect(capped?.fineAmount).toBe(5_000);
    expect(capped?.approvalPenalty).toBe(-4);

    const broke = evaluateAuditScandal({
      groupName: "Empty PAC",
      wasAlreadyRestricted: false,
      restrictedUntilTurn: 34,
      currentTurn: 10,
      treasuryAfterSpend: 0,
      maxFineLocal: 5_000,
      scrutinyAfterAction: 60,
      scrutinyThreshold: 60,
    });
    expect(broke?.fineAmount).toBe(0);
    expect(broke?.approvalPenalty).toBe(-2);
    expect(broke?.headline).not.toContain("fine");
  });
});
