/**
 * Known non-national demographic approval groups authored on crisis effects.
 * Each maps to a player-facing label and real census bucket keys on
 * `Character.bucketApprovals` so group-tagged approval hits never silently
 * collapse into national `governmentApprovals.approvalRating`.
 *
 * Kept strictly pure (no DB/server imports) because client UI components import
 * `approvalGroupLabel` via `effectLabels.ts`.
 */
export interface ApprovalGroupSpec {
  label: string;
  bucketsFor: (countryId: string) => readonly string[];
}

const LABOUR_BUCKETS_BY_COUNTRY: Record<string, readonly string[]> = {
  default: ["income:low"],
  US: ["wealth:low", "education:no_college", "age:young"],
  UK: ["income:low", "education:no_qualifications", "urbanization:urban"],
  IE: ["income:low", "education:primary_or_less", "age:young"],
};

const BUSINESS_BUCKETS_BY_COUNTRY: Record<string, readonly string[]> = {
  default: ["income:high"],
  US: ["wealth:high", "age:mature"],
  UK: ["income:high", "age:mature", "urbanization:rural"],
  IE: ["income:high", "urbanization:rural"],
};

const APPROVAL_GROUP_SPECS: Record<string, ApprovalGroupSpec> = {
  workers: {
    label: "Workers Approval",
    bucketsFor: (countryId) =>
      LABOUR_BUCKETS_BY_COUNTRY[countryId] ?? LABOUR_BUCKETS_BY_COUNTRY.default,
  },
  business: {
    label: "Business Approval",
    bucketsFor: (countryId) =>
      BUSINESS_BUCKETS_BY_COUNTRY[countryId] ?? BUSINESS_BUCKETS_BY_COUNTRY.default,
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
