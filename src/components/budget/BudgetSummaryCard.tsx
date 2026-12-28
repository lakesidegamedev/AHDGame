"use client";

import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { useWorldPreset } from "@/hooks/useWorldPreset";
import { resolveCountryDisplayCurrency } from "@/lib/currency/displayCurrency";
import { currencySymbolSep } from "@/lib/currency/symbolSep";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

interface BudgetSummaryCardProps {
  label: string;
  value: number;
  trend?: number;
  variant?: "default" | "surplus" | "deficit";
  currencyCode?: string;
  /** Country ID - used to derive currency when currencyCode is not available */
  countryId?: string;
}

export function BudgetSummaryCard({
  label,
  value,
  trend,
  variant = "default",
  currencyCode,
  countryId,
}: BudgetSummaryCardProps) {
  const preset = useWorldPreset();
  const derivedCode =
    currencyCode ?? (countryId ? resolveCountryDisplayCurrency(countryId, preset) : undefined);
  const fallbackPrefix = getCurrencyPrefix(countryId, currencyCode, preset);
  const budgetFmt = useBudgetCurrencyFormat(derivedCode, fallbackPrefix);
  const prefix = derivedCode ? budgetFmt.displaySymbol : fallbackPrefix;
  const sep = currencySymbolSep(prefix);

  const formatMoney = (n: number) => {
    const converted = derivedCode ? budgetFmt.convertLocalToDisplay(n) : n;
    const abs = Math.abs(converted);
    const sign = converted < 0 ? "-" : "";
    if (abs >= 1e12) return `${sign}${prefix}${sep}${(abs / 1e12).toFixed(1)}T`;
    if (abs >= 1e9) return `${sign}${prefix}${sep}${(abs / 1e9).toFixed(1)}B`;
    return `${sign}${prefix}${sep}${(abs / 1e6).toFixed(1)}M`;
  };

  const variantStyles = {
    default: "bg-card border-card-border",
    surplus: "bg-success/10 border-success/30",
    deficit: "bg-error/10 border-error/30",
  };

  const valueStyles = {
    default: "text-foreground",
    surplus: "text-success",
    deficit: "text-error",
  };

  return (
    <div className={`rounded-xl border p-4 ${variantStyles[variant]}`}>
      <p className="text-body text-muted mb-1">{label}</p>
      <p className={`text-heading font-bold ${valueStyles[variant]}`}>{formatMoney(value)}</p>
      {trend !== undefined && (
        <p className={`text-body-sm mt-1 ${trend >= 0 ? "text-success" : "text-error"}`}>
          {trend >= 0 ? "▲" : "▼"} {Math.abs(trend).toFixed(1)}%
        </p>
      )}
    </div>
  );
}
