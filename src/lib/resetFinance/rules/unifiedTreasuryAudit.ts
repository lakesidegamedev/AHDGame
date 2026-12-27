import type { ResetSystemVersion } from "@/lib/resetVersions/rules";

export const FULL_SIM_2027_MAJORS = ["US", "CA", "UK", "DE", "JP", "CN"] as const;
export const CABINET_V2_2027_MAJORS = ["US", "CA", "UK", "JP"] as const;
export const LEGACY_FUNDED_2027_MAJORS = ["DE", "CN"] as const;

export type TreasuryCashLedgerKind = "resetNationalTreasuries" | "federalBudget.treasuryCashLocal";

export type TreasuryAuditIssueKind =
  "missing_reset_treasury" | "dual_ledger_drift" | "non_finite_cash" | "negative_cash";

export interface UnifiedTreasuryAuditInput {
  countryId: string;
  cabinetVersion: ResetSystemVersion;
  resetCashLocal: number | null;
  legacyCashLocal: number | null;
}

export interface UnifiedTreasuryCountryStatus {
  countryId: string;
  cabinetVersion: ResetSystemVersion;
  canonicalLedger: TreasuryCashLedgerKind;
  canonicalCashLocal: number;
  resetCashLocal: number | null;
  legacyCashLocal: number | null;
  issues: TreasuryAuditIssueKind[];
}

export interface UnifiedTreasuryAuditReport {
  ok: boolean;
  countries: UnifiedTreasuryCountryStatus[];
  issues: Array<{ countryId: string; kind: TreasuryAuditIssueKind; detail: string }>;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function evaluateUnifiedTreasuryAudit(
  inputs: readonly UnifiedTreasuryAuditInput[]
): UnifiedTreasuryAuditReport {
  const countries: UnifiedTreasuryCountryStatus[] = [];
  const issues: Array<{ countryId: string; kind: TreasuryAuditIssueKind; detail: string }> = [];

  for (const entry of inputs) {
    const rowIssues: TreasuryAuditIssueKind[] = [];
    const expectsReset = entry.cabinetVersion === "v2";
    const canonicalLedger: TreasuryCashLedgerKind = expectsReset
      ? "resetNationalTreasuries"
      : "federalBudget.treasuryCashLocal";

    if (expectsReset) {
      if (entry.resetCashLocal === null) {
        rowIssues.push("missing_reset_treasury");
        issues.push({
          countryId: entry.countryId,
          kind: "missing_reset_treasury",
          detail: `${entry.countryId} runs Cabinet v2 without a resetNationalTreasuries cash row.`,
        });
      } else if (!isFiniteNumber(entry.resetCashLocal)) {
        rowIssues.push("non_finite_cash");
        issues.push({
          countryId: entry.countryId,
          kind: "non_finite_cash",
          detail: `${entry.countryId} resetNationalTreasuries.cash is non-finite.`,
        });
      } else if (entry.resetCashLocal < 0) {
        rowIssues.push("negative_cash");
        issues.push({
          countryId: entry.countryId,
          kind: "negative_cash",
          detail: `${entry.countryId} resetNationalTreasuries.cash is negative (${entry.resetCashLocal}).`,
        });
      }

      if (isFiniteNumber(entry.legacyCashLocal) && Math.abs(entry.legacyCashLocal) > 1e-6) {
        rowIssues.push("dual_ledger_drift");
        issues.push({
          countryId: entry.countryId,
          kind: "dual_ledger_drift",
          detail: `${entry.countryId} carries non-zero legacy treasuryCashLocal (${entry.legacyCashLocal}) alongside resetNationalTreasuries.`,
        });
      }
    } else {
      if (entry.legacyCashLocal !== null && !isFiniteNumber(entry.legacyCashLocal)) {
        rowIssues.push("non_finite_cash");
        issues.push({
          countryId: entry.countryId,
          kind: "non_finite_cash",
          detail: `${entry.countryId} federalBudget.treasuryCashLocal is non-finite.`,
        });
      } else if (isFiniteNumber(entry.legacyCashLocal) && entry.legacyCashLocal < 0) {
        rowIssues.push("negative_cash");
        issues.push({
          countryId: entry.countryId,
          kind: "negative_cash",
          detail: `${entry.countryId} federalBudget.treasuryCashLocal is negative (${entry.legacyCashLocal}).`,
        });
      }

      if (isFiniteNumber(entry.resetCashLocal) && Math.abs(entry.resetCashLocal) > 1e-6) {
        rowIssues.push("dual_ledger_drift");
        issues.push({
          countryId: entry.countryId,
          kind: "dual_ledger_drift",
          detail: `${entry.countryId} carries non-zero resetNationalTreasuries.cash (${entry.resetCashLocal}) outside Cabinet v2.`,
        });
      }
    }

    const canonicalCashLocal = expectsReset
      ? isFiniteNumber(entry.resetCashLocal)
        ? entry.resetCashLocal
        : 0
      : isFiniteNumber(entry.legacyCashLocal)
        ? entry.legacyCashLocal
        : 0;

    countries.push({
      countryId: entry.countryId,
      cabinetVersion: entry.cabinetVersion,
      canonicalLedger,
      canonicalCashLocal,
      resetCashLocal: entry.resetCashLocal,
      legacyCashLocal: entry.legacyCashLocal,
      issues: rowIssues,
    });
  }

  return {
    ok: issues.length === 0,
    countries,
    issues,
  };
}
