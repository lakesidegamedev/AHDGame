"use client";

import { formatMoney } from "@/lib/ui/numbers";
import { formatCurrencyCompactChip, formatFundsCompact1dp } from "@/lib/utils/formattersCore";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

export interface BudgetStatItem {
  label: string;
  value: number;
  /** Override colour class for this stat (e.g. "text-success", "text-error") */
  colorClass?: string;
}

export interface BudgetSummaryPanelProps {
  /** Title shown above stats, such as "State Budget" */
  title: string;
  /** Currency symbol for the displayed amounts */
  currencySymbol?: string;
  /** Native ISO currency code when conversion to display preference is desired */
  currencyCode?: string;
  /** Ordered list of stats to display */
  stats: BudgetStatItem[];
  /** Net balance (revenue - spending). Drives the border colour. */
  balance: number;
  /** Optional warning badge text (e.g. "Over Budget (3 turns)") */
  warningBadge?: string;
}

function formatAmount(amount: number, symbol: string): string {
  if (!Number.isFinite(amount)) return formatMoney(amount, { symbol });
  const magnitude = Math.abs(amount);
  if (magnitude >= 1e9) return formatCurrencyCompactChip(amount, symbol);
  if (magnitude >= 1e6) return formatFundsCompact1dp(amount, symbol);
  if (magnitude >= 1e3) return `${formatMoney(amount / 1e3, { symbol })}K`;
  return formatMoney(amount, { symbol });
}

export function BudgetSummaryPanel({
  title,
  currencySymbol = "$",
  currencyCode,
  stats,
  balance,
  warningBadge,
}: BudgetSummaryPanelProps) {
  const budgetFmt = useBudgetCurrencyFormat(currencyCode, currencySymbol);
  const effectiveSymbol = currencyCode ? budgetFmt.displaySymbol : currencySymbol;
  const toDisplay = (v: number) => (currencyCode ? budgetFmt.convertLocalToDisplay(v) : v);
  const borderColor = balance < 0 ? "border-error" : "border-success";

  return (
    <div className={`rounded-xl border-2 ${borderColor} bg-card p-5`}>
      <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
        <h3 className="text-body-lg font-semibold text-foreground">{title}</h3>
        {warningBadge && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-error/40 bg-error/10 px-3 py-1 text-body-sm font-semibold text-error">
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
              />
            </svg>
            {warningBadge}
          </span>
        )}
      </div>

      <div className="flex gap-x-6 overflow-x-auto pb-1">
        {stats.map((stat) => (
          <div key={stat.label} className="shrink-0">
            <span className="block text-body-sm font-medium text-muted mb-0.5 whitespace-nowrap">
              {stat.label}
            </span>
            <span
              className={`text-body font-bold tabular-nums ${stat.colorClass ?? "text-foreground"}`}
            >
              {stat.colorClass && Number.isFinite(stat.value) && stat.value >= 0.5 ? "+" : ""}
              {formatAmount(toDisplay(stat.value), effectiveSymbol)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
