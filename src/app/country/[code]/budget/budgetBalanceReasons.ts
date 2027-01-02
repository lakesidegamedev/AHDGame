import type { DeltaReason } from "@/components/ui/WhyThisMoved";
export {
  FEDERAL_REVENUE_FALLBACK_DESCRIPTIONS,
  FEDERAL_REVENUE_FALLBACK_LABELS,
  FEDERAL_SPENDING_FALLBACK_DESCRIPTIONS,
  FEDERAL_SPENDING_FALLBACK_LABELS,
  resolveFederalRevenueDescription,
  resolveFederalRevenueLabel,
  resolveFederalSpendingDescription,
  resolveFederalSpendingLabel,
} from "@/components/budget/budgetLineLabels";

export interface BudgetBalanceLine {
  id: string;
  label: string;
  amount: number;
}

/**
 * Reconcile top revenue and spending drivers (plus an explicit residual line)
 * so every displayed driver sums exactly to `totalDelta` in tenths of % GDP.
 */
export function buildBudgetBalanceReasons(input: {
  revenueLines: readonly BudgetBalanceLine[];
  spendingLines: readonly BudgetBalanceLine[];
  revenueTotal: number;
  spendingTotal: number;
  gdpBase: number;
  formatMoney: (amount: number) => string;
  maxRevenueDrivers?: number;
  maxSpendingDrivers?: number;
}): { totalDelta: number; reasons: DeltaReason[] } {
  const safeGdp = Math.max(input.gdpBase, 1);
  const toTenths = (amount: number) => Math.round((amount / safeGdp) * 1000);
  const balance = input.revenueTotal - input.spendingTotal;
  const totalTenths = toTenths(balance);
  const maxRev = input.maxRevenueDrivers ?? 3;
  const maxSpend = input.maxSpendingDrivers ?? 3;

  const pickedRev = [...input.revenueLines]
    .filter((line) => line.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, maxRev);

  const nonZeroSpend = [...input.spendingLines]
    .filter((line) => Math.abs(line.amount) > 0)
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const pickedSpend = nonZeroSpend.slice(0, maxSpend);
  const debtInterest = nonZeroSpend.find((line) => line.id === "debtInterest" && line.amount > 0);
  if (debtInterest && !pickedSpend.some((line) => line.id === "debtInterest")) {
    pickedSpend.push(debtInterest);
  }

  const revLabelCounts = new Set(pickedRev.map((line) => line.label));
  const spendLabelCounts = new Set(pickedSpend.map((line) => line.label));

  const selected: Array<{ label: string; tenths: number; detail: string }> = [];
  let pickedRevSum = 0;
  for (const line of pickedRev) {
    const tenths = toTenths(line.amount);
    if (tenths === 0) continue;
    pickedRevSum += line.amount;
    const label = spendLabelCounts.has(line.label) ? `${line.label} (revenue)` : line.label;
    selected.push({
      label,
      tenths,
      detail: `Annual revenue line (${input.formatMoney(line.amount)}).`,
    });
  }

  let pickedSpendSum = 0;
  for (const line of pickedSpend) {
    const tenths = toTenths(-line.amount);
    if (tenths === 0) continue;
    pickedSpendSum += line.amount;
    const label = revLabelCounts.has(line.label) ? `${line.label} (spending)` : line.label;
    selected.push({
      label,
      tenths,
      detail:
        line.id === "debtInterest"
          ? `Annual interest paid on government debt (${input.formatMoney(line.amount)}).`
          : `Annual spending line (${input.formatMoney(line.amount)}).`,
    });
  }

  const usedTenths = selected.reduce((sum, item) => sum + item.tenths, 0);
  const residualTenths = totalTenths - usedTenths;
  const remainingRev = input.revenueTotal - pickedRevSum;
  const remainingSpend = input.spendingTotal - pickedSpendSum;

  const reasons: DeltaReason[] = selected.map((item) => ({
    label: item.label,
    delta: item.tenths / 10,
    detail: item.detail,
  }));

  if (
    residualTenths !== 0 ||
    (reasons.length === 0 && (input.revenueTotal > 0 || input.spendingTotal > 0))
  ) {
    const parts: string[] = [];
    if (Math.abs(remainingRev) > 1)
      parts.push(`other revenue (${input.formatMoney(remainingRev)})`);
    if (Math.abs(remainingSpend) > 1)
      parts.push(`other spending (${input.formatMoney(remainingSpend)})`);
    reasons.push({
      label: "Other revenue and spending",
      delta: residualTenths / 10,
      detail:
        parts.length > 0
          ? `Net impact of ${parts.join(" less ")}.`
          : "Rounding adjustment across budget lines.",
    });
  }

  return {
    totalDelta: totalTenths / 10,
    reasons,
  };
}
