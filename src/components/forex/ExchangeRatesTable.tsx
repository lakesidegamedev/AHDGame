"use client";

import Link from "next/link";
import type { ExchangeRateDisplay } from "@/app/country/[code]/forex/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { CURRENCY_SYMBOLS } from "@/lib/constants/currencyCodes";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import {
  CURRENCY_COLORS,
  CURRENCY_NAMES,
  CURRENCY_FLAG_CODE,
} from "@/components/forex/currencyDisplay";
import { internalPerCurrencyUnit, formatInternalRate } from "./formatters";
import { CountryFlag } from "@/components/CountryFlag";

interface Props {
  rates: ExchangeRateDisplay[];
  /**
   * Non-player currencies shown in a collapsed accordion (westernized econ-only
   * first). Omit or pass [] to hide the accordion.
   */
  otherRates?: ExchangeRateDisplay[];
  /** Viewer home currency for cross-rate display. */
  homeCurrency?: CurrencyCode;
  /** Exchange rate of the viewer's home currency (units per ₳). */
  homeRate?: number;
  /**
   * Row Trade — same semantics as the currency detail page: trade vs home toward `currency`
   * (parent supplies home + counter leg when row is home).
   */
  onOpenTradeForCurrency?: (currency: CurrencyCode) => void;
  countryCode?: string; // used to build detail page URLs, defaults to "us"
}

function RateRow({
  rate,
  countryCode,
  homeCurrency,
  homeRate,
  rowIdx,
  onOpenTradeForCurrency,
}: {
  rate: ExchangeRateDisplay;
  countryCode: string;
  homeCurrency?: CurrencyCode;
  homeRate?: number;
  rowIdx: number;
  onOpenTradeForCurrency?: (currency: CurrencyCode) => void;
}) {
  const code = rate.currencyCode;
  const name = CURRENCY_NAMES[code] ?? code;
  const color = CURRENCY_COLORS[code] ?? "var(--color-muted)";
  const change = rate.strengthVsBase;
  const internalRate = internalPerCurrencyUnit(rate.rate);
  const buyVol = rate.buyVolume24 ?? 0;
  const sellVol = rate.sellVolume24 ?? 0;
  const buyNative = Math.round(buyVol * rate.rate);
  const sellNative = Math.round(sellVol * rate.rate);
  const crossPerHome =
    homeCurrency && homeRate && homeRate > 0 && code !== homeCurrency && rate.rate > 0
      ? rate.rate / homeRate
      : null;

  return (
    <tr className={rowIdx % 2 === 0 ? "bg-card" : "bg-card-elevated/35"}>
      <td className="px-2.5 py-2.5 sm:px-4 sm:py-3">
        <Link
          href={`/country/${countryCode}/forex/${code}`}
          className="flex items-center gap-2.5 group"
        >
          <CountryFlag
            country={(CURRENCY_FLAG_CODE[code] ?? code).toUpperCase()}
            size="sm"
            className="rounded-[2px] shrink-0"
          />
          <div>
            <div className="flex items-center gap-1.5">
              <span
                className="inline-flex items-center px-1.5 py-0.5 rounded text-body-sm font-bold"
                style={{ backgroundColor: color + "1a", color }}
              >
                {CURRENCY_SYMBOLS[code] ?? code} {code}
              </span>
            </div>
            <div className="text-body-sm text-muted mt-0.5">{name}</div>
          </div>
        </Link>
      </td>

      <td className="px-2.5 py-2.5 text-right sm:px-4 sm:py-3">
        <div className="font-mono font-medium tabular-nums text-foreground">
          {internalRate == null ? "-" : formatInternalRate(internalRate)}
          <span className="text-muted text-body-sm ml-1">₳/{code}</span>
        </div>
        {crossPerHome != null && homeCurrency && (
          <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
            1 {homeCurrency} ={" "}
            {crossPerHome >= 100
              ? crossPerHome.toFixed(1)
              : crossPerHome >= 10
                ? crossPerHome.toFixed(2)
                : crossPerHome.toFixed(4)}{" "}
            {code}
          </div>
        )}
      </td>

      <td className="px-2.5 py-2.5 text-right sm:px-4 sm:py-3">
        <span
          className={`tabular-nums font-medium text-body-sm ${
            change > 0 ? "text-success" : change < 0 ? "text-error" : "text-muted"
          }`}
        >
          {change > 0 ? "+" : ""}
          {change.toFixed(2)}%
        </span>
      </td>

      <td className="px-4 py-3 text-right text-muted font-mono text-body-sm hidden sm:table-cell">
        {buyVol > 0 ? (
          <span title={`${formatCurrencyFaceAmount(buyNative, code)} (24 turns)`}>
            {formatCurrencyFaceAmount(buyNative, code)}
          </span>
        ) : (
          <span className="text-muted/40">-</span>
        )}
      </td>

      <td className="px-4 py-3 text-right text-muted font-mono text-body-sm hidden sm:table-cell">
        {sellVol > 0 ? (
          <span title={`${formatCurrencyFaceAmount(sellNative, code)} (24 turns)`}>
            {formatCurrencyFaceAmount(sellNative, code)}
          </span>
        ) : (
          <span className="text-muted/40">-</span>
        )}
      </td>

      <td className="px-2.5 py-2.5 text-right sm:px-4 sm:py-3">
        {rate.tradable === false ? (
          <span
            className="text-body-sm text-muted"
            title="A planned economy's money has a fixed official rate and cannot be traded."
          >
            Fixed rate
          </span>
        ) : (
          <button
            onClick={(e) => {
              e.preventDefault();
              onOpenTradeForCurrency?.(code);
            }}
            className="rounded-md border border-primary/30 bg-primary/10 px-3 py-1 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors"
          >
            Trade
          </button>
        )}
      </td>
    </tr>
  );
}

function RatesTableBody({
  rates,
  countryCode,
  homeCurrency,
  homeRate,
  onOpenTradeForCurrency,
}: {
  rates: ExchangeRateDisplay[];
  countryCode: string;
  homeCurrency?: CurrencyCode;
  homeRate?: number;
  onOpenTradeForCurrency?: (currency: CurrencyCode) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-body-sm">
        <thead>
          <tr className="border-b border-card-border bg-card-elevated/40 text-body-sm uppercase tracking-[0.06em] text-muted">
            <th className="px-2.5 py-2.5 text-left font-medium sm:px-4">Currency</th>
            <th className="px-2.5 py-2.5 text-right font-medium sm:px-4">
              <span>Rate</span>
              <span className="hidden text-body-sm font-normal normal-case tracking-normal text-muted/70 sm:block">
                ₳ per 1 currency unit
              </span>
            </th>
            <th className="px-2.5 py-2.5 text-right font-medium sm:px-4">
              <span className="sm:hidden">vs. Base</span>
              <span className="hidden sm:inline">Strength vs. Base</span>
              <span className="hidden text-body-sm font-normal normal-case tracking-normal text-muted/70 sm:block">
                Positive = currency stronger
              </span>
            </th>
            <th className="px-4 py-2.5 text-right font-medium hidden sm:table-cell">Buy vol</th>
            <th className="px-4 py-2.5 text-right font-medium hidden sm:table-cell">Sell vol</th>
            <th className="px-2.5 py-2.5 text-right font-medium sm:px-4">
              {/* Trade button column */}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-card-border/50">
          {rates.map((rate, rowIdx) => (
            <RateRow
              key={rate.currencyCode}
              rate={rate}
              countryCode={countryCode}
              homeCurrency={homeCurrency}
              homeRate={homeRate}
              rowIdx={rowIdx}
              onOpenTradeForCurrency={onOpenTradeForCurrency}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ExchangeRatesTable({
  rates,
  otherRates = [],
  homeCurrency,
  homeRate,
  onOpenTradeForCurrency,
  countryCode = "us",
}: Props) {
  if (rates.length === 0 && otherRates.length === 0) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-6 text-center text-muted shadow-card">
        No exchange rate data available
      </div>
    );
  }

  const primary = rates.length > 0 ? rates : otherRates;
  const accordionRates = rates.length > 0 ? otherRates : [];

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
        <div className="border-b border-card-border px-5 py-3.5">
          <h2 className="text-body font-semibold text-foreground">Currencies</h2>
          <p className="mt-0.5 text-body-sm text-muted">
            {accordionRates.length > 0 ? "Player-enabled nations. " : null}
            {homeCurrency && homeRate
              ? `Shows direct ${homeCurrency} conversion alongside internal ₳ anchor value.`
              : "Each rate is the value of one currency unit in ₳. A higher rate means a stronger currency."}
          </p>
        </div>

        <RatesTableBody
          rates={primary}
          countryCode={countryCode}
          homeCurrency={homeCurrency}
          homeRate={homeRate}
          onOpenTradeForCurrency={onOpenTradeForCurrency}
        />
      </div>

      {accordionRates.length > 0 && (
        <details className="group overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 border-b border-transparent px-5 py-3.5 transition-colors hover:bg-card-elevated/40 group-open:border-card-border [&::-webkit-details-marker]:hidden">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="select-none text-muted transition-transform duration-200 group-open:rotate-90"
                  aria-hidden
                >
                  ▸
                </span>
                <h2 className="text-body font-semibold text-foreground">Other currencies</h2>
                <span className="rounded-full bg-card-elevated px-2 py-0.5 font-mono text-body-sm font-semibold tabular-nums text-muted">
                  {accordionRates.length}
                </span>
              </div>
              <p className="mt-0.5 pl-5 text-body-sm text-muted">
                Econ-only and other market nations - westernized first, then planned economies.
              </p>
            </div>
            <span className="shrink-0 text-body-sm text-muted group-open:hidden">Show</span>
            <span className="hidden shrink-0 text-body-sm text-muted group-open:inline">Hide</span>
          </summary>
          <RatesTableBody
            rates={accordionRates}
            countryCode={countryCode}
            homeCurrency={homeCurrency}
            homeRate={homeRate}
            onOpenTradeForCurrency={onOpenTradeForCurrency}
          />
        </details>
      )}
    </div>
  );
}
