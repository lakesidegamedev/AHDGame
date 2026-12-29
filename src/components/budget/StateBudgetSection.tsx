"use client";

import { useEffect, useState } from "react";
import { SupplyDocketLink } from "./SupplyDocketLink";
import { IncomeTaxRates } from "./IncomeTaxRates";
import { BudgetSummaryCard } from "./BudgetSummaryCard";
import type { StateBudget } from "@/lib/db/types/budget";
import { regionApiSubUrl } from "@/lib/urls";

interface BudgetData {
  budget: StateBudget;
  supplyDocketAvailable?: boolean;
  grantBreakdown: { program: string; amount: number }[];
  grantBreakdownNote?: string;
}

interface StateBudgetSectionProps {
  stateId: string;
  countryId: string;
  regionCode: string;
}

import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { checkTaxLine, reconcileRevenueLines } from "@/lib/budget/rules/stateRevenueLines";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { useWorldPreset } from "@/hooks/useWorldPreset";
import { resolveCountryDisplayCurrency } from "@/lib/currency/displayCurrency";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

const TAX_BASE_LABELS: Record<string, string> = {
  incomeTax: "Taxable Income",
  salesTax: "Taxable Sales",
  domesticCorporateTax: "Domestic Corporate Profits",
  foreignCorporateTax: "Foreign Corporate Profits",
  propertyTax: "Property Value",
};

// Map revenue keys to tax base field names
const REVENUE_TO_TAX_BASE: Record<string, string> = {
  incomeTax: "taxableIncome",
  salesTax: "taxableSales",
  domesticCorporateTax: "domesticCorporateProfits",
  foreignCorporateTax: "foreignCorporateProfits",
  propertyTax: "propertyValue",
};

function humanizeKey(key: string) {
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function getNumericField(record: unknown, key: string): number | undefined {
  if (!record || typeof record !== "object") return undefined;
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "number" ? value : undefined;
}

export function StateBudgetSection({ stateId, countryId, regionCode }: StateBudgetSectionProps) {
  const [data, setData] = useState<BudgetData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(regionApiSubUrl(countryId, regionCode, "budget"))
      .then((res) => res.json())
      .then((data) => {
        setData(data);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [stateId, countryId, regionCode]);

  const preset = useWorldPreset();
  const derivedCurrencyCode =
    (data?.budget as { currencyCode?: string } | undefined)?.currencyCode ??
    resolveCountryDisplayCurrency(countryId, preset);
  const budgetFmt = useBudgetCurrencyFormat(
    derivedCurrencyCode,
    getCurrencyPrefix(countryId, undefined, preset)
  );
  const formatMoney = (n: number) => budgetFmt.formatCompact(n, { oneDecimal: true });

  if (loading) {
    return <p className="text-muted">Loading budget...</p>;
  }

  if (!data?.budget) {
    return <p className="text-muted">Budget data not available.</p>;
  }

  const { budget, grantBreakdown } = data;
  const netBalance = budget.surplus;
  const { lines: revenueLines, total: revenueTotal } = reconcileRevenueLines(budget.revenue);

  return (
    <div className="space-y-6">
      <h2 className="text-heading font-semibold">State budget - FY{budget.fiscalYear}</h2>

      <SupplyDocketLink
        countryId={countryId}
        stateId={stateId}
        enabled={Boolean(data.supplyDocketAvailable)}
        inline
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
        <BudgetSummaryCard
          label="Revenue"
          value={budget.revenue.total}
          currencyCode={derivedCurrencyCode}
          countryId={countryId}
        />
        <BudgetSummaryCard
          label="Spending"
          value={budget.spending.total}
          currencyCode={derivedCurrencyCode}
          countryId={countryId}
        />
        <BudgetSummaryCard
          label="Annual surplus / deficit"
          value={netBalance}
          variant={netBalance >= 0 ? "surplus" : "deficit"}
          currencyCode={derivedCurrencyCode}
          countryId={countryId}
        />
        <BudgetSummaryCard
          label="Cash balance"
          value={budget.balance}
          currencyCode={derivedCurrencyCode}
          countryId={countryId}
        />
        <BudgetSummaryCard
          label="Debt"
          value={budget.financing?.principal ?? 0}
          currencyCode={derivedCurrencyCode}
          countryId={countryId}
        />
      </div>

      {budget.taxRates && <IncomeTaxRates rates={budget.taxRates} />}
      {/* Revenue & Spending */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="rounded-xl border border-card-border bg-card p-4">
          <h3 className="font-medium mb-3">Revenue sources</h3>
          <div className="space-y-2 text-body">
            {revenueLines.map(({ key, value }) => {
              const taxRate = getNumericField(budget.taxRates, key);
              // Use stored tax base if available, otherwise derive from revenue/rate
              const taxBaseField = REVENUE_TO_TAX_BASE[key];
              const rawTaxBase =
                taxBaseField && budget.taxBases
                  ? Reflect.get(budget.taxBases, taxBaseField)
                  : undefined;
              const storedTaxBase = typeof rawTaxBase === "number" ? rawTaxBase : undefined;
              const taxBase =
                storedTaxBase ?? (taxRate && taxRate > 0 ? value / (taxRate / 100) : 0);
              const baseLabel = TAX_BASE_LABELS[key] || "Tax Base";
              const check = checkTaxLine(value, taxRate, storedTaxBase);
              const lagNote =
                check.computed != null && !check.matches
                  ? `Base times rate is ${formatMoney(check.computed)}. Booked revenue was set from the tax base as it stood earlier this year.`
                  : null;
              return (
                <div key={key} className="flex justify-between items-center">
                  <div className="flex items-center gap-2">
                    <span className="capitalize">
                      {key === "federalGrants"
                        ? getCountryClientConfig(countryId as CountryId).centralGovernmentLabel
                        : key === "unitemisedRevenue"
                          ? "Other revenue"
                          : key.replace(/([A-Z])/g, " $1")}
                    </span>
                    {taxRate !== undefined && (
                      <span
                        className="text-body-sm text-muted bg-card-muted px-1.5 py-0.5 rounded cursor-help relative group"
                        title={`${baseLabel}: ${formatMoney(taxBase)} × ${taxRate.toFixed(1)}%${check.matches ? ` = ${formatMoney(value)}` : `. Booked ${formatMoney(value)}. ${lagNote}`}`}
                      >
                        {taxRate.toFixed(1)}%
                        <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 bg-background border border-card-border rounded-lg shadow-lg text-body-sm whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-10">
                          <span className="block font-medium text-foreground mb-1">
                            Revenue calculation
                          </span>
                          <span className="block text-muted">
                            {baseLabel}: {formatMoney(taxBase)}
                          </span>
                          <span className="block text-muted">Tax rate: {taxRate.toFixed(1)}%</span>
                          <span className="block text-foreground font-medium mt-1">
                            {check.matches ? "= " : "Booked: "}
                            {formatMoney(value)}
                          </span>
                          {lagNote && <span className="block text-muted">{lagNote}</span>}
                        </span>
                      </span>
                    )}
                  </div>
                  <span className="font-mono">{formatMoney(value)}</span>
                </div>
              );
            })}
            <div className="flex justify-between border-t border-card-border pt-2 font-medium">
              <span>Total revenue</span>
              <span className="font-mono">{formatMoney(revenueTotal)}</span>
            </div>
          </div>
        </div>
        <div className="rounded-xl border border-card-border bg-card p-4">
          <h3 className="font-medium mb-3">Spending by category</h3>
          <div className="space-y-2 text-body">
            <div className="flex justify-between">
              <span>Interest payments</span>
              <span className="font-mono">
                {formatMoney(budget.spending.interestPayments ?? 0)}
              </span>
            </div>
            {Object.entries(budget.spending.byCategory).map(([key, value]) => (
              <div key={key} className="flex justify-between">
                <span>{humanizeKey(key)}</span>
                <span className="font-mono">{formatMoney(value)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Grants Breakdown */}
      <div className="rounded-xl border border-card-border bg-card p-4">
        <h3 className="font-medium mb-3">
          {getCountryClientConfig(countryId as CountryId).centralGovernmentLabel} Received
        </h3>
        <div className="space-y-2 text-body">
          {grantBreakdown.map((grant) => (
            <div key={grant.program} className="flex justify-between">
              <span>{grant.program}</span>
              <span className="font-mono">{formatMoney(grant.amount)}</span>
            </div>
          ))}
          {data.grantBreakdownNote && (
            <p className="text-body-sm text-muted">{data.grantBreakdownNote}</p>
          )}
        </div>
      </div>
    </div>
  );
}
