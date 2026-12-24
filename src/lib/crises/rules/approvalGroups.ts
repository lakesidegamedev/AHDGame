import { segmentsFor } from "@/lib/crises/unionBanStrike";

/**
 * Known non-national demographic approval groups authored on crisis effects.
 * Each maps to a player-facing label and real census bucket keys on
 * `Character.bucketApprovals` so group-tagged approval hits never silently
 * collapse into national `governmentApprovals.approvalRating`.
 */
export interface ApprovalGroupSpec {
  label: string;
  bucketsFor: (countryId: string) => readonly string[];
}

const APPROVAL_GROUP_SPECS: Record<string, ApprovalGroupSpec> = {
  workers: {
    label: "Workers Approval",
    bucketsFor: (countryId) => segmentsFor(countryId).labour,
  },
  business: {
    label: "Business Approval",
    bucketsFor: (countryId) => segmentsFor(countryId).business,
  },
  reformers: {
    label: "Reformers Approval",
    bucketsFor: () => ["age:young"],
  },
  base: {
    label: "Party Base Approval",
    bucketsFor: () => ["age:mature"],
  },
  youthVoters: {
    label: "Youth Voters Approval",
    bucketsFor: () => ["age:young"],
  },
  urbanCommunities: {
    label: "Urban Communities Approval",
    bucketsFor: () => ["urbanization:urban"],
  },
  civilRightsMovement: {
    label: "Civil Rights Movement Approval",
    bucketsFor: () => ["age:young", "urbanization:urban"],
  },
};

export function isTargetedApprovalGroup(group: string | null | undefined): boolean {
  if (!group || group === "government") return false;
  return Object.prototype.hasOwnProperty.call(APPROVAL_GROUP_SPECS, group);
}

export function approvalGroupLabel(group: string | null | undefined): string {
  if (!group || group === "government") return "Government Approval";
  return APPROVAL_GROUP_SPECS[group]?.label ?? "Government Approval";
}

export function approvalGroupBuckets(group: string, countryId: string): readonly string[] {
  return APPROVAL_GROUP_SPECS[group]?.bucketsFor(countryId) ?? [];
}
