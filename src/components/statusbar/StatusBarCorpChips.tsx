"use client";

import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { CorpHistoryPoint, CorpStats } from "@/contexts/CharacterStatsContext";
import { formatCompactAmount, formatCount, formatPercent, formatScore } from "@/lib/ui/numbers";
import { BreakdownRow } from "./BreakdownRow";
import { CorpCashStatusChip } from "./CorpCashStatusChip";
import { Sparkline } from "./Sparkline";
import { StatusChip } from "./StatusChip";
import { TooltipLink } from "./TooltipLink";

function signedChangeTone(pct: number): string {
  const shown = Number(formatScore(pct, 1));
  if (shown > 0) return "text-success";
  if (shown < 0) return "text-error";
  return "text-muted";
}

export function StatusBarCorpChips({
  isFullLayout,
  corp,
  ceoCorpCurrency,
  toInternalFrom,
  formatAmount,
  formatFull,
  formatListingPrice,
}: {
  isFullLayout: boolean;
  corp: CorpStats;
  ceoCorpCurrency?: CurrencyCode;
  toInternalFrom: (amount: number, from: CurrencyCode) => number;
  formatAmount: (internal: number, native?: CurrencyCode) => string;
  formatFull: (internal: number, native?: CurrencyCode) => string;
  formatListingPrice: (price: number, native?: CurrencyCode) => string;
}) {
  const corpHistory: CorpHistoryPoint[] = corp.history ?? [];
  const cashHistory = corpHistory.map((h) => h.liquidCapital);

  return (
    <>
      <div
        className={`hidden sm:block w-px h-4 bg-card-border/60 ${isFullLayout ? "mx-2 sm:mx-3" : "mx-0.5"}`}
      />
      <span className="hidden sm:inline text-body-sm font-medium text-muted mr-0.5">Corp</span>

      {corp.isPrivate !== true && (
        <StatusChip
          wrapperClassName="hidden sm:inline-flex"
          colorClasses={
            Number(formatScore(corp.priceChange1h ?? 0, 1)) < 0
              ? "bg-error/10 text-error hover:bg-error/20"
              : "bg-info/10 text-info hover:bg-info/20"
          }
          icon={
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"
              />
            </svg>
          }
          value={
            <>
              <span className="text-muted/70 font-semibold" title={corp.name}>
                {corp.tickerSymbol || corp.name}
              </span>
              <span>{formatListingPrice(corp.sharePrice ?? 0, ceoCorpCurrency)}</span>
              <span className={signedChangeTone(corp.priceChange1h ?? 0)}>
                {(corp.priceChange1h ?? 0) > 0 ? "+" : ""}
                {formatPercent(corp.priceChange1h ?? 0, 1)}
              </span>
            </>
          }
          ariaLabel={`${corp.name} stock price`}
          renderTooltip={() => {
            const sharePriceHistory = corpHistory.flatMap((h) =>
              h.sharePrice == null ? [] : [h.sharePrice]
            );
            const latestSettledTurn = corpHistory.at(-1)?.turn ?? null;
            return (
              <>
                <p className="font-semibold text-foreground mb-2">{corp.name}</p>
                <div className="space-y-1 text-body-sm mb-2">
                  <BreakdownRow
                    label={`Live share price${ceoCorpCurrency ? ` (${ceoCorpCurrency})` : ""}`}
                    value={formatListingPrice(corp.sharePrice ?? 0, ceoCorpCurrency)}
                  />
                  {latestSettledTurn != null && (
                    <BreakdownRow label="Last settled close" value={`Turn ${latestSettledTurn}`} />
                  )}
                  <BreakdownRow
                    label="Change (1 turn)"
                    value={`${(corp.priceChange1h ?? 0) >= 0 ? "+" : ""}${formatPercent(corp.priceChange1h ?? 0, 2)}`}
                    valueClass={(corp.priceChange1h ?? 0) >= 0 ? "text-success" : "text-error"}
                  />
                </div>
                {sharePriceHistory.length >= 2 && (
                  <div className="mt-1 mb-2">
                    <p className="text-body-sm text-muted mb-1">
                      Share price (last {sharePriceHistory.length} turns)
                    </p>
                    <Sparkline
                      data={sharePriceHistory}
                      color={(corp.priceChange1h ?? 0) >= 0 ? "var(--success)" : "var(--error)"}
                      width={188}
                      height={30}
                    />
                  </div>
                )}
                <TooltipLink href={`/corporation/${corp.sequentialId}`}>
                  View corporation
                </TooltipLink>
              </>
            );
          }}
        />
      )}

      <CorpCashStatusChip
        corp={corp}
        cashHistory={cashHistory}
        toInternalFrom={toInternalFrom}
        formatAmount={formatAmount}
        formatFull={formatFull}
      />

      <StatusChip
        colorClasses="bg-primary/10 text-primary hover:bg-primary/20"
        width={240}
        icon={
          <svg
            className="hidden sm:block h-3 w-3"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"
            />
          </svg>
        }
        value={
          <>
            <span className="hidden sm:inline text-primary/70 font-semibold text-body-sm">
              Mktg
            </span>
            {corp.marketingStrength >= 1_000
              ? formatCompactAmount(corp.marketingStrength)
              : formatScore(corp.marketingStrength, 2)}
          </>
        }
        ariaLabel={`${corp.name} marketing strength`}
        renderTooltip={() => {
          const msHistory = corpHistory.map((h) => h.marketingStrength);
          return (
            <>
              <p className="font-semibold text-foreground mb-2">{corp.name}</p>
              <BreakdownRow
                label="Marketing strength"
                value={formatCount(Math.round(corp.marketingStrength))}
                valueClass="text-primary"
              />
              {msHistory.length >= 2 && (
                <div className="mt-2 mb-1">
                  <p className="text-body-sm text-muted mb-1">
                    Marketing strength (last {msHistory.length} turns)
                  </p>
                  <Sparkline data={msHistory} color="var(--primary)" width={208} height={30} />
                </div>
              )}
              <p className="text-body-sm text-muted leading-relaxed mt-1">
                Sets how many plants and what odds you get when you split a rival&apos;s sector,
                against their strength. Grows from daily marketing spend.
              </p>
              <TooltipLink href={`/corporation/${corp.sequentialId}`}>View corporation</TooltipLink>
            </>
          );
        }}
      />
    </>
  );
}
