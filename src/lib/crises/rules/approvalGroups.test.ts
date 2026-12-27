import { describe, expect, it } from "vitest";
import { formatCrisisEffectTarget } from "@/lib/crises/effectLabels";
import {
  approvalGroupBuckets,
  approvalGroupLabel,
  isTargetedApprovalGroup,
} from "./approvalGroups";
import type { CrisisEffect } from "@/lib/db/types/crisis";

function approvalEffect(group: string | null): CrisisEffect {
  return {
    effectType: "flat",
    targetType: "approval",
    metricCategory: group,
    metricField: "overall",
    value: -5,
    sectorType: null,
    strategyId: null,
    label: "Test approval hit",
  };
}

describe("approvalGroups", () => {
  it("distinguishes national government approval from targeted demographic groups", () => {
    expect(isTargetedApprovalGroup("government")).toBe(false);
    expect(isTargetedApprovalGroup(null)).toBe(false);
    expect(isTargetedApprovalGroup("workers")).toBe(true);
    expect(isTargetedApprovalGroup("business")).toBe(true);
    expect(isTargetedApprovalGroup("reformers")).toBe(true);
    expect(isTargetedApprovalGroup("base")).toBe(true);
  });

  it("renders group-specific labels instead of Government Approval", () => {
    expect(formatCrisisEffectTarget(approvalEffect("government"))).toBe("Government Approval");
    expect(formatCrisisEffectTarget(approvalEffect(null))).toBe("Government Approval");
    expect(formatCrisisEffectTarget(approvalEffect("workers"))).toBe("Workers Approval");
    expect(formatCrisisEffectTarget(approvalEffect("business"))).toBe("Business Approval");
    expect(formatCrisisEffectTarget(approvalEffect("youthVoters"))).toBe("Youth Voters Approval");
    expect(approvalGroupLabel("civilRightsMovement")).toBe("Civil Rights Movement Approval");
  });

  it("resolves real census bucket keys for every targeted group", () => {
    expect(approvalGroupBuckets("workers", "US").length).toBeGreaterThan(0);
    expect(approvalGroupBuckets("business", "US").length).toBeGreaterThan(0);
    expect(approvalGroupBuckets("reformers", "UK").length).toBeGreaterThan(0);
    expect(approvalGroupBuckets("urbanCommunities", "DE").length).toBeGreaterThan(0);
  });
});
