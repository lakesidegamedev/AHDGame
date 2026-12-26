"use client";

import type { ReserveLeaderDisplay } from "@/app/country/[code]/forex/types";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import { CountryFlag } from "@/components/CountryFlag";
import { CURRENCY_NAMES, CURRENCY_FLAG_CODE } from "@/components/forex/currencyDisplay";

interface Props {
  leaders: ReserveLeaderDisplay[];
}

/** Format a volatility reduction (0.5 -> "-50%"); trims trailing .0 (12.5 stays). */
function formatReductionPct(reduction: number): string {
  const pct = reduction * 100;
  return `-${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

/**
 * Full reserve-currency league table by FX reserve volume held across every
 * central bank. Shows each currency's value in the viewer's display preference
 * plus the actual units held. The top three earn a rank-based safe-haven buff
 * (#1 −50%, #2 −25%, #3 −12.5% per-turn volatility), surfaced inline on each row.
 */
export function ReserveLeaders({ leaders }: Props) {
  const { formatAmount } = useCurrency();

  if (leaders.length === 0) return null;

  return (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
      <div className="border-b border-card-border px-5 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-body font-semibold text-foreground">Reserve currencies</h2>
          <span className="rounded-md border border-card-border bg-background px-2 py-0.5 font-mono text-body-sm font-medium text-muted">
            Top 3: -50% / -25% / -12.5% volatility
          </span>
        </div>
        <p className="mt-1 text-body-sm text-muted">
          Ranked by FX reserves held across central banks (domestic lending reserves excluded). Top
          three earn safe-haven status with lower per-turn rate volatility.
        </p>
      </div>

      <ul className="divide-y divide-card-border">
        {leaders.map((leader) => {
          const flagCountry = (
            CURRENCY_FLAG_CODE[leader.currencyCode] ?? leader.currencyCode
          ).toUpperCase();
          const hasBuff = leader.volatilityReduction > 0;
          return (
            <li
              key={leader.currencyCode}
              className="flex items-start gap-3 px-4 py-3 sm:items-center sm:gap-4 sm:px-5"
            >
              <span
                className={`w-6 shrink-0 pt-0.5 text-center font-mono text-body font-bold tabular-nums sm:pt-0 ${
                  hasBuff ? "text-foreground" : "text-muted"
                }`}
              >
                {leader.rank}
              </span>
              <CountryFlag
                country={flagCountry}
                size="sm"
                className="mt-1 shrink-0 rounded-[2px] sm:mt-0"
              />
              <div className="min-w-0 flex-1 overflow-hidden">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-body font-semibold text-foreground">
                    {leader.currencyCode}
                  </span>
                  <span className="truncate text-body-sm text-muted">
                    {CURRENCY_NAMES[leader.currencyCode] ?? leader.currencyCode}
                  </span>
                  {leader.isLeading && (
                    <span className="max-w-full rounded-full border border-card-border px-2 py-0.5 text-body-sm font-medium leading-tight text-muted">
                      Leading
                      <span className="hidden sm:inline"> exchange currency</span>
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-body-sm text-muted">
                  <span>
                    {formatCurrencyFaceAmount(leader.units, leader.currencyCode)} held in reserve
                  </span>
                  {hasBuff && (
                    <span className="inline-flex items-center gap-1 font-medium text-foreground">
                      <span aria-hidden>▼</span>
                      {formatReductionPct(leader.volatilityReduction)} volatility
                    </span>
                  )}
                </div>
              </div>
              <div className="shrink-0 pl-2 text-right">
                <div className="text-body font-semibold tabular-nums text-foreground">
                  {formatAmount(leader.internalValue)}
                </div>
                <div className="text-body-sm font-medium text-muted">Reserve value</div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
