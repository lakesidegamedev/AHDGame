import { allocatePaidAuthority } from "@/lib/resetFinance/rules/paidAuthority";
import type { LawFundingControl } from "@/lib/resetLegislation/rules/fundingControl";

export const ANNUAL_APPROPRIATION_COUNTRIES = ["US", "CA"] as const;
export type AnnualAppropriationCountry = (typeof ANNUAL_APPROPRIATION_COUNTRIES)[number];

export function isAnnualAppropriationCountry(
  country: string
): country is AnnualAppropriationCountry {
  return ANNUAL_APPROPRIATION_COUNTRIES.some((candidate) => candidate === country);
}

export interface DepartmentAppropriation {
  departmentId: string;
  discretionaryLimit: number;
}

export const ANNUAL_APPROPRIATION_REDUCTION_LINE = "unappropriatedDiscretionary";
export const ANNUAL_APPROPRIATION_REDUCTION_LABEL = "Spending removed by annual limits";

export function applyNationalAppropriationReduction(
  byCategory: Record<string, number>,
  annualReduction: number
) {
  if (annualReduction <= 0) return byCategory;
  const primarySpending = Object.values(byCategory).reduce((total, amount) => total + amount, 0);
  const reduction = Math.min(annualReduction, Math.max(0, primarySpending));
  return reduction > 0
    ? { ...byCategory, [ANNUAL_APPROPRIATION_REDUCTION_LINE]: -reduction }
    : byCategory;
}

export function applyAnnualDepartmentAppropriation(
  annualDemand: Readonly<Record<string, number>>,
  fundingControls: Readonly<Record<string, LawFundingControl>>,
  discretionaryLimit: number
): Record<string, number> {
  if (!Number.isSafeInteger(discretionaryLimit) || discretionaryLimit < 0) {
    throw new Error("Invalid discretionary appropriation");
  }
  const authorized = { ...annualDemand };
  const discretionary = Object.entries(annualDemand)
    .filter(([id]) => fundingControls[id] === "adjustable")
    .map(([id, due]) => ({ id, due }));
  const requested = discretionary.reduce((sum, { due }) => sum + due, 0);
  if (discretionaryLimit >= requested) return authorized;
  return { ...authorized, ...allocatePaidAuthority(discretionaryLimit, discretionary) };
}
