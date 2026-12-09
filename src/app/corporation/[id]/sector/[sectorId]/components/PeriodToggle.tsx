"use client";

import {
  MONEY_PERIODS,
  MONEY_PERIOD_HELP,
  MONEY_PERIOD_LABEL,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";

interface PeriodToggleProps {
  period: MoneyPeriod;
  onChange: (period: MoneyPeriod) => void;
  className?: string;
}

/** Compact segmented timescale switcher shared across sector workspace panels. */
export default function PeriodToggle({ period, onChange, className }: PeriodToggleProps) {
  return (
    <div
      className={`inline-flex shrink-0 items-center rounded-lg border border-card-border bg-background p-0.5 ${className ?? ""}`}
      role="tablist"
      aria-label="Time period"
      title={MONEY_PERIOD_HELP}
    >
      {MONEY_PERIODS.map((p) => {
        const active = period === p;
        return (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(p)}
            className={`rounded-md px-2 py-0.5 text-caption font-semibold transition-colors ${
              active
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted hover:text-foreground"
            }`}
          >
            {MONEY_PERIOD_LABEL[p]}
          </button>
        );
      })}
    </div>
  );
}
