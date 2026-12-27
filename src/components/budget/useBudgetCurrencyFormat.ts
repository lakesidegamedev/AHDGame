"use client";

import { useMemo } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useWorldFlagsSeed } from "@/contexts/WorldFlagsSeedContext";
import {
  CURRENCY_ANCHOR_COUNTRY,
  getEraAwareCurrencySymbol,
  type CurrencyCode,
} from "@/lib/constants/currencyCodes";
import { displayQuote, validDisplayRate } from "@/lib/currency/rules/display";
import { currencySymbolSep } from "@/lib/currency/symbolSep";
import { formatFundsCompact1dp } from "@/lib/utils/formattersCore";
import { currencySymbolFor, formatScaledMagnitude } from "./supplyMoneyFormat";

export interface BudgetCompactFormatOptions {
  /** Prefix positive non-zero values with "+". */
  signed?: boolean;
  /** Render one fixed decimal place at every scale tier. */
  oneDecimal?: boolean;
  /** When false, render full integer units instead of K/M/B/T abbreviations. */
  compactScale?: boolean;
  /** Label returned when the input amount is null, undefined, or non-finite. */
  unavailableLabel?: string;
}

export interface BudgetCurrencyFormatter {
  /** Converts a budget-native local-currency amount into the viewer's display currency. */
  convertLocalToDisplay: (localAmount: number) => number;
  /** Formats a local-currency budget amount compactly (or exact if compactScale is false). */
  formatCompact: (
    localAmount: number | null | undefined,
    options?: BudgetCompactFormatOptions
  ) => string;
  /** Formats a local-currency budget amount with full integer precision in the display currency. */
  formatFull: (localAmount: number | null | undefined, unavailableLabel?: string) => string;
  /** Display currency symbol matching the viewer's active preference. */
  displaySymbol: string;
  /** Display currency code ("internal" for Base ₳, otherwise ISO code). */
  displayCode: string;
  /** Multiplier from native local currency units to display currency units. */
  scaleFactor: number;
  /** True when conversion moved values out of the budget's native currency. */
  isConverted: boolean;
  /** Native currency symbol for fallback or tooltip context. */
  nativeSymbol: string;
}

function formatFullWithSymbol(value: number, symbol: string): string {
  const sep = currencySymbolSep(symbol);
  if (!Number.isFinite(value)) return `${symbol}${sep}-`;
  const rounded = Math.round(value);
  const sign = rounded < 0 ? "-" : "";
  return `${sign}${symbol}${sep}${Math.abs(rounded).toLocaleString("en-US")}`;
}

/**
 * Pure helper to resolve scale factor and display symbol for a budget denominated
 * in `nativeCurrencyCode` under the viewer's currency preference and rate maps.
 */
export function resolveBudgetDisplayConversion(params: {
  nativeCurrencyCode?: CurrencyCode | string | null;
  fallbackSymbol?: string;
  displayCurrencyPreference: string;
  homeCurrency: CurrencyCode;
  forexEnabled: boolean;
  forexRates: Partial<Record<CurrencyCode, number>> | null;
  baseRates: Partial<Record<CurrencyCode, number>> | null;
  preset: string;
  eurozoneEnabled: boolean;
  euroMemberCurrencies?: readonly CurrencyCode[];
}): {
  displaySymbol: string;
  displayCode: string;
  nativeSymbol: string;
  scaleFactor: number;
  isConverted: boolean;
} {
  const {
    nativeCurrencyCode,
    fallbackSymbol,
    displayCurrencyPreference,
    homeCurrency,
    forexEnabled,
    forexRates,
    baseRates,
    preset,
    eurozoneEnabled,
    euroMemberCurrencies,
  } = params;

  const normalizedNative =
    typeof nativeCurrencyCode === "string" && nativeCurrencyCode.trim().length > 0
      ? (nativeCurrencyCode.trim().toUpperCase() as CurrencyCode)
      : null;

  const nativeSymbol = normalizedNative
    ? (getEraAwareCurrencySymbol(
        normalizedNative,
        preset,
        eurozoneEnabled,
        CURRENCY_ANCHOR_COUNTRY[normalizedNative]
      ) ?? currencySymbolFor(normalizedNative))
    : (fallbackSymbol ?? "$");

  if (!normalizedNative) {
    return {
      displaySymbol: fallbackSymbol ?? nativeSymbol,
      displayCode: "local",
      nativeSymbol,
      scaleFactor: 1,
      isConverted: false,
    };
  }

  // "local" explicitly keeps the budget in its native currency.
  if (displayCurrencyPreference === "local") {
    return {
      displaySymbol: nativeSymbol,
      displayCode: normalizedNative,
      nativeSymbol,
      scaleFactor: 1,
      isConverted: false,
    };
  }

  const targetCode =
    displayCurrencyPreference === "home" ? homeCurrency : displayCurrencyPreference;

  if (targetCode === normalizedNative) {
    return {
      displaySymbol: nativeSymbol,
      displayCode: normalizedNative,
      nativeSymbol,
      scaleFactor: 1,
      isConverted: false,
    };
  }

  if (!forexEnabled) {
    return {
      displaySymbol: nativeSymbol,
      displayCode: normalizedNative,
      nativeSymbol,
      scaleFactor: 1,
      isConverted: false,
    };
  }

  const liveFrom = forexRates?.[normalizedNative];
  const fromRate = validDisplayRate(liveFrom) ? liveFrom : baseRates?.[normalizedNative];

  // Without a valid source rate for the budget's native currency, keep native
  // units and symbol so values never get relabeled at a 1:1 ratio.
  if (!validDisplayRate(fromRate)) {
    return {
      displaySymbol: nativeSymbol,
      displayCode: normalizedNative,
      nativeSymbol,
      scaleFactor: 1,
      isConverted: false,
    };
  }

  const quote = displayQuote({
    preference: displayCurrencyPreference as CurrencyCode | "internal" | "home" | "local",
    homeCurrency,
    nativeCurrency: normalizedNative,
    rates: forexRates ?? {},
    baseRates,
    context: {
      preset,
      eurozoneEnabled,
      euroMemberCurrencies,
    },
  });

  if (
    displayCurrencyPreference !== "internal" &&
    quote.symbol === "₳" &&
    !validDisplayRate(forexRates?.[targetCode as CurrencyCode]) &&
    !validDisplayRate(baseRates?.[targetCode as CurrencyCode])
  ) {
    return {
      displaySymbol: nativeSymbol,
      displayCode: normalizedNative,
      nativeSymbol,
      scaleFactor: 1,
      isConverted: false,
    };
  }

  return {
    displaySymbol: quote.symbol,
    displayCode: displayCurrencyPreference === "internal" ? "internal" : targetCode,
    nativeSymbol,
    scaleFactor: quote.rate / fromRate,
    isConverted: true,
  };
}

/**
 * Formats budget values stored in a country's native currency (e.g. IRR, RUB,
 * UAH, EUR, USD) into the viewer's selected display currency preference.
 */
export function useBudgetCurrencyFormat(
  nativeCurrencyCode?: CurrencyCode | string | null,
  fallbackSymbol?: string
): BudgetCurrencyFormatter {
  const {
    currencyCode: homeCurrency,
    displayCurrencyPreference,
    forexEnabled,
    forexRates,
    baseRates,
  } = useCurrency();
  const { initialFlags } = useWorldFlagsSeed();
  const preset = initialFlags?.preset ?? "2027-default";
  const eurozoneEnabled = initialFlags?.eurozoneEnabled ?? true;
  const euroMemberCurrencies = initialFlags?.euroMemberCurrencies;

  return useMemo(() => {
    const resolved = resolveBudgetDisplayConversion({
      nativeCurrencyCode,
      fallbackSymbol,
      displayCurrencyPreference,
      homeCurrency,
      forexEnabled,
      forexRates,
      baseRates,
      preset,
      eurozoneEnabled,
      euroMemberCurrencies,
    });

    const convertLocalToDisplay = (localAmount: number): number =>
      localAmount * resolved.scaleFactor;

    const formatFull = (
      localAmount: number | null | undefined,
      unavailableLabel = "Unavailable"
    ): string => {
      if (localAmount === null || localAmount === undefined || !Number.isFinite(localAmount)) {
        return unavailableLabel;
      }
      return formatFullWithSymbol(convertLocalToDisplay(localAmount), resolved.displaySymbol);
    };

    const formatCompact = (
      localAmount: number | null | undefined,
      options?: BudgetCompactFormatOptions
    ): string => {
      const unavailableLabel = options?.unavailableLabel ?? "Unavailable";
      if (localAmount === null || localAmount === undefined || !Number.isFinite(localAmount)) {
        return unavailableLabel;
      }
      const converted = convertLocalToDisplay(localAmount);
      const compactScale = options?.compactScale ?? true;
      if (!compactScale) {
        const formatted = formatFullWithSymbol(converted, resolved.displaySymbol);
        return options?.signed && converted > 0 && !formatted.startsWith("+")
          ? `+${formatted}`
          : formatted;
      }
      const body = options?.oneDecimal
        ? formatFundsCompact1dp(converted, resolved.displaySymbol)
        : Math.abs(converted) < 0.5
          ? `${resolved.displaySymbol}0`
          : `${converted < 0 ? "-" : ""}${formatScaledMagnitude(Math.abs(converted), resolved.displaySymbol)}`;
      if (options?.signed && converted >= 0.5 && !body.startsWith("+") && !body.startsWith("-")) {
        return `+${body}`;
      }
      return body;
    };

    return {
      convertLocalToDisplay,
      formatCompact,
      formatFull,
      displaySymbol: resolved.displaySymbol,
      displayCode: resolved.displayCode,
      scaleFactor: resolved.scaleFactor,
      isConverted: resolved.isConverted,
      nativeSymbol: resolved.nativeSymbol,
    };
  }, [
    nativeCurrencyCode,
    fallbackSymbol,
    displayCurrencyPreference,
    homeCurrency,
    forexEnabled,
    forexRates,
    baseRates,
    preset,
    eurozoneEnabled,
    euroMemberCurrencies,
  ]);
}
