import { ANNUAL_APPROPRIATION_REDUCTION_LINE } from "@/lib/budget/rules/annualAppropriations";
import { includedAuthorityPerTurn } from "@/lib/governmentFinance/rules/appropriation";
import type { CashAuthorityClaim } from "./cashTurn";

interface PrimaryBudgetSpendingSnapshot {
  total?: number;
  debtInterest?: number;
  byCategory?: Readonly<Record<string, number>>;
}

export function nonDepartmentSpendingClaimId(countryId: string): string {
  return `${countryId}:non_department_spending`;
}

/**
 * Resolve active primary annual spending from a national budget, restoring
 * base spending once crisis austerity expires and adding back any annual
 * appropriation reduction already enforced on department claims.
 */
function resolveActiveUnreducedPrimarySpendingAnnual(input: {
  turn: number;
  spending?: PrimaryBudgetSpendingSnapshot;
  financialCrisisAusterityUntilTurn?: number;
  financialCrisisAusterityBaseSpending?: PrimaryBudgetSpendingSnapshot;
}): number | null {
  const active =
    input.financialCrisisAusterityUntilTurn !== undefined &&
    input.turn >= input.financialCrisisAusterityUntilTurn &&
    input.financialCrisisAusterityBaseSpending
      ? input.financialCrisisAusterityBaseSpending
      : input.spending;
  if (!active || typeof active.total !== "number" || !Number.isFinite(active.total)) {
    return null;
  }
  const debtInterest =
    typeof active.debtInterest === "number" && Number.isFinite(active.debtInterest)
      ? Math.max(0, active.debtInterest)
      : 0;
  const rawReduction = active.byCategory?.[ANNUAL_APPROPRIATION_REDUCTION_LINE];
  const bookedReduction =
    typeof rawReduction === "number" && Number.isFinite(rawReduction) && rawReduction < 0
      ? -rawReduction
      : 0;
  return Math.max(0, active.total - debtInterest + bookedReduction);
}

/**
 * Build the per-turn claim for primary national spending outside seeded Cabinet
 * department accounts (GDP-scaled outlays, formula grants growth, sector
 * subsidies, and non-departmental obligations). Measuring the residual against
 * unconstrained department claims keeps enacted discretionary cuts and supply
 * lapses from being re-absorbed into this line.
 */
export function buildNonDepartmentPrimarySpendingClaim(input: {
  countryId: string;
  turn: number;
  spending?: PrimaryBudgetSpendingSnapshot;
  financialCrisisAusterityUntilTurn?: number;
  financialCrisisAusterityBaseSpending?: PrimaryBudgetSpendingSnapshot;
  unconstrainedCabinetClaimsTotal: number;
  priorArrears?: number;
}): CashAuthorityClaim | null {
  const id = nonDepartmentSpendingClaimId(input.countryId);
  const priorArrears =
    typeof input.priorArrears === "number" &&
    Number.isSafeInteger(input.priorArrears) &&
    input.priorArrears > 0
      ? input.priorArrears
      : 0;
  const annualPrimary = resolveActiveUnreducedPrimarySpendingAnnual(input);
  if (annualPrimary === null) {
    return priorArrears > 0 ? { id, category: "existing", amount: 0 } : null;
  }
  const safeAnnual = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(annualPrimary)));
  const scheduledPrimaryPerTurn = includedAuthorityPerTurn(safeAnnual, input.turn);
  const baselineCabinet =
    Number.isSafeInteger(input.unconstrainedCabinetClaimsTotal) &&
    input.unconstrainedCabinetClaimsTotal > 0
      ? input.unconstrainedCabinetClaimsTotal
      : 0;
  const residual = Math.max(0, scheduledPrimaryPerTurn - baselineCabinet);
  if (residual === 0 && priorArrears === 0) return null;
  return {
    id,
    category: "existing",
    amount: residual,
  };
}
