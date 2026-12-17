"use client";

import {
  MONEY_PERIODS,
  MONEY_PERIOD_HELP,
  MONEY_PERIOD_LABEL,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";

interface PeriodToggleProps {
  period: MoneyPeriod;
  onChange: (period: MoneyPeriod) => void;
  className?: string;
}

/** Compact segmented timescale switcher shared across sector workspace panels. */
export default function PeriodToggle({ period, onChange, className }: PeriodToggleProps) {
  return (
    <div
      className={`${PILL_TRACK} shrink-0 border border-card-border ${className ?? ""}`}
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
            className={`px-2 py-0.5 text-body-sm ${pillClass(active)}`}
          >
            {MONEY_PERIOD_LABEL[p]}
          </button>
        );
      })}
    </div>
  );
}
