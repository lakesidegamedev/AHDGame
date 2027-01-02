import type { DeltaReason } from "@/components/ui/WhyThisMoved";
import type { StateBudget } from "@/lib/db/types/budget";

export const STATE_TAX_BASE_LABELS: Readonly<Record<string, string>> = {
  incomeTax: "Taxable income",
  capitalGainsTax: "Realized capital gains",
  salesTax: "Taxable sales",
  domesticCorporateTax: "Domestic corporate profits",
  foreignCorporateTax: "Foreign corporate profits",
  propertyTax: "Property value",
  exciseTax: "Excisable goods and fuel",
  severanceTax: "Resource extraction output",
  estateTax: "Taxable estate transfers",
};

export const STATE_REVENUE_TO_TAX_BASE: Readonly<Record<string, string>> = {
  incomeTax: "taxableIncome",
  capitalGainsTax: "taxableIncome",
  salesTax: "taxableSales",
  domesticCorporateTax: "domesticCorporateProfits",
  foreignCorporateTax: "foreignCorporateProfits",
  propertyTax: "propertyValue",
  exciseTax: "excisableGoods",
  severanceTax: "extractionValue",
  estateTax: "estateValue",
};

export const STATE_REVENUE_LABELS: Readonly<Record<string, string>> = {
  incomeTax: "Income tax",
  capitalGainsTax: "Capital gains tax",
  salesTax: "Sales tax",
  domesticCorporateTax: "Domestic corporate tax",
  foreignCorporateTax: "Foreign corporate tax",
  propertyTax: "Property tax",
  exciseTax: "Excise & fuel tax",
  severanceTax: "Severance & resource tax",
  estateTax: "Estate & inheritance tax",
  tradeTax: "Trade tax",
  resourceRoyalties: "Resource royalties",
  other: "Other revenue",
  unitemisedRevenue: "Other / rounding",
};

export const STATE_SPENDING_LABELS: Readonly<Record<string, string>> = {
  education: "Education",
  healthcare: "Healthcare",
  health: "Healthcare",
  transportation: "Transportation",
  infrastructure: "Infrastructure",
  publicSafety: "Public safety",
  welfareAndHousing: "Welfare & housing",
  welfare: "Welfare",
  pensionsAndBenefits: "Pensions & benefits",
  environmentAndEnergy: "Environment & energy",
  environment: "Environment",
  sectorSubsidies: "Industry subsidies",
  resetLegislation: "Regional programs",
  other: "Other spending",
  resourceProspecting: "Resource prospecting",
  interestPayments: "Interest payments",
  unitemisedSpending: "Other / rounding",
};

export function humanizeBudgetKey(key: string): string {
  const spaced = key
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .trim();
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

export function formatStateRevenueLabel(key: string, centralGovernmentLabel: string): string {
  if (key === "federalGrants") return centralGovernmentLabel;
  return STATE_REVENUE_LABELS[key] ?? humanizeBudgetKey(key);
}

export function formatStateSpendingLabel(key: string): string {
  return STATE_SPENDING_LABELS[key] ?? humanizeBudgetKey(key);
}

export interface ReconciledStateLine {
  key: string;
  label: string;
  value: number;
}

/**
 * Build spending rows whose sum equals `spending.total`, including every
 * `byCategory` entry, `resourceProspecting`, `interestPayments`, and an
 * explicit residual row if the booked total ever differs.
 */
export function reconcileStateSpendingLines(spending: StateBudget["spending"]): {
  lines: ReconciledStateLine[];
  total: number;
} {
  const lines: ReconciledStateLine[] = [];

  if (spending.interestPayments !== undefined || (spending.interestPayments ?? 0) !== 0) {
    lines.push({
      key: "interestPayments",
      label: formatStateSpendingLabel("interestPayments"),
      value: spending.interestPayments ?? 0,
    });
  }

  for (const [key, value] of Object.entries(spending.byCategory ?? {})) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (value === 0) continue;
    lines.push({
      key,
      label: formatStateSpendingLabel(key),
      value,
    });
  }

  if (
    typeof spending.resourceProspecting === "number" &&
    Number.isFinite(spending.resourceProspecting) &&
    spending.resourceProspecting !== 0
  ) {
    lines.push({
      key: "resourceProspecting",
      label: formatStateSpendingLabel("resourceProspecting"),
      value: spending.resourceProspecting,
    });
  }

  const listed = lines.reduce((sum, line) => sum + line.value, 0);
  const total =
    typeof spending.total === "number" && Number.isFinite(spending.total) ? spending.total : listed;
  const residual = total - listed;
  if (Math.abs(residual) > Math.max(0.01, Math.abs(total) * 1e-6)) {
    lines.push({
      key: "unitemisedSpending",
      label: formatStateSpendingLabel("unitemisedSpending"),
      value: residual,
    });
  }

  return { lines, total };
}

/**
 * Build reconciled `WhyThisMoved` balance drivers whose deltas sum exactly to
 * the state's net annual surplus or deficit.
 */
export function buildStateBudgetBalanceReasons(input: {
  revenueLines: readonly ReconciledStateLine[];
  spendingLines: readonly ReconciledStateLine[];
  revenueTotal: number;
  spendingTotal: number;
  netBalance: number;
  formatMoney: (amount: number) => string;
}): DeltaReason[] {
  const pickedRev = [...input.revenueLines]
    .filter((line) => line.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 3);
  const pickedSpend = [...input.spendingLines]
    .filter((line) => Math.abs(line.value) > 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, 3);

  const revLabels = new Set(pickedRev.map((line) => line.label));
  const spendLabels = new Set(pickedSpend.map((line) => line.label));

  const reasons: DeltaReason[] = [];
  let pickedRevSum = 0;
  for (const line of pickedRev) {
    pickedRevSum += line.value;
    reasons.push({
      label: spendLabels.has(line.label) ? `${line.label} (revenue)` : line.label,
      delta: line.value,
      detail: `Annual regional revenue (${input.formatMoney(line.value)}).`,
    });
  }

  let pickedSpendSum = 0;
  for (const line of pickedSpend) {
    pickedSpendSum += line.value;
    reasons.push({
      label: revLabels.has(line.label) ? `${line.label} (spending)` : line.label,
      delta: -line.value,
      detail: `Annual regional spending (${input.formatMoney(line.value)}).`,
    });
  }

  const accounted = reasons.reduce((sum, reason) => sum + reason.delta, 0);
  const residual = input.netBalance - accounted;
  const remainingRev = input.revenueTotal - pickedRevSum;
  const remainingSpend = input.spendingTotal - pickedSpendSum;

  if (Math.abs(residual) > 0.01) {
    const parts: string[] = [];
    if (Math.abs(remainingRev) > 0.01)
      parts.push(`other revenue (${input.formatMoney(remainingRev)})`);
    if (Math.abs(remainingSpend) > 0.01)
      parts.push(`other spending (${input.formatMoney(remainingSpend)})`);
    reasons.push({
      label: "Other revenue and spending",
      delta: residual,
      detail:
        parts.length > 0 ? `Remaining ${parts.join(" less ")}.` : "Remaining balance adjustment.",
    });
  }

  return reasons;
}
