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

export interface AnnualDepartmentRosterAccount {
  departmentId: string;
  externallySettled: boolean;
  familyAnnualDemand: Readonly<Record<string, number>>;
}

/**
 * Translate an omnibus supply plan's program percentages and cancellations into
 * canonical per-department annual discretionary ceilings (`DepartmentAppropriation[]`)
 * so the omnibus workbench writes directly into the single annual-budget schedule.
 * Ceilings are bounded by `[0, discretionaryDemand]` so an omnibus slider never
 * overrides the statutory annual demand cap.
 */
export function deriveDepartmentAppropriationsFromSupplyPlan<
  T extends AnnualDepartmentRosterAccount,
>(
  accounts: readonly T[],
  fundingControlFor: (account: T, familyId: string) => LawFundingControl,
  plan: {
    kind: "annual" | "continuation" | "omnibus";
    lines?: readonly { programId: string; percent: number }[];
    cancelledPrograms?: readonly string[];
  },
  priorEnactedLimits?: readonly DepartmentAppropriation[]
): DepartmentAppropriation[] {
  const priorByDept = new Map(
    (priorEnactedLimits ?? []).map((item) => [item.departmentId, item.discretionaryLimit])
  );
  const percentByProgram = new Map(
    (plan.lines ?? []).map((line) => [line.programId, line.percent])
  );
  const cancelled = new Set(plan.cancelledPrograms ?? []);
  const limits: DepartmentAppropriation[] = [];
  for (const account of [...accounts].sort((a, b) =>
    a.departmentId.localeCompare(b.departmentId)
  )) {
    if (account.externallySettled) continue;
    let discretionaryDemand = 0;
    let discretionaryLimit = 0;
    for (const [familyId, annualAmount] of Object.entries(account.familyAnnualDemand)) {
      if (fundingControlFor(account, familyId) !== "adjustable") continue;
      if (!Number.isSafeInteger(annualAmount) || annualAmount <= 0) continue;
      discretionaryDemand += annualAmount;
      const pct = cancelled.has(familyId)
        ? 0
        : Math.min(100, Math.max(0, Math.round(percentByProgram.get(familyId) ?? 100)));
      if (pct === 100) {
        discretionaryLimit += annualAmount;
      } else if (pct > 0) {
        discretionaryLimit += Number(
          (BigInt(annualAmount) * BigInt(pct) + BigInt(50)) / BigInt(100)
        );
      }
    }
    if (discretionaryDemand <= 0) continue;
    const carried =
      plan.kind === "continuation" ? priorByDept.get(account.departmentId) : undefined;
    const resolved =
      carried !== undefined ? Math.min(discretionaryDemand, carried) : discretionaryLimit;
    limits.push({
      departmentId: account.departmentId,
      discretionaryLimit: Math.max(0, Math.min(discretionaryDemand, resolved)),
    });
  }
  return limits;
}
