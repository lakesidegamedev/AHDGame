"use client";

import { useEffect, useState } from "react";
import { SupplyDocketLink } from "./SupplyDocketLink";
import { IncomeTaxRates } from "./IncomeTaxRates";
import { BudgetSummaryCard } from "./BudgetSummaryCard";
import { WhyThisMoved } from "@/components/ui/WhyThisMoved";
import { Tooltip } from "@/components/ui/Tooltip";
import type { StateBudget } from "@/lib/db/types/budget";
import { regionApiSubUrl } from "@/lib/urls";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { checkTaxLine, reconcileRevenueLines } from "@/lib/budget/rules/stateRevenueLines";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { useWorldPreset } from "@/hooks/useWorldPreset";
import { resolveCountryDisplayCurrency } from "@/lib/currency/displayCurrency";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";
import {
  buildStateBudgetBalanceReasons,
  formatStateRevenueLabel,
  reconcileStateSpendingLines,
  STATE_REVENUE_TO_TAX_BASE,
  STATE_TAX_BASE_LABELS,
} from "./stateBudgetReconciliation";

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
      .then((payload) => {
        setData(payload);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [stateId, countryId, regionCode]);

  const preset = useWorldPreset();
  const countryConfig = getCountryClientConfig(countryId as CountryId, preset);
  const regionLabel = countryConfig?.regionLabel ?? "Regional";
  const centralGovernmentLabel = countryConfig?.centralGovernmentLabel ?? "Federal grants";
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
  const { lines: rawRevenueLines, total: revenueTotal } = reconcileRevenueLines(budget.revenue);
  const revenueLines = rawRevenueLines.map((line) => ({
    ...line,
    label: formatStateRevenueLabel(line.key, centralGovernmentLabel),
  }));
  const { lines: spendingLines, total: spendingTotal } = reconcileStateSpendingLines(
    budget.spending
  );
  const balanceReasons = buildStateBudgetBalanceReasons({
    revenueLines,
    spendingLines,
    revenueTotal,
    spendingTotal,
    netBalance,
    formatMoney,
  });

  return (
    <div className="space-y-6">
      <h2 className="text-heading font-semibold">
        {regionLabel} FY{budget.fiscalYear} Budget
      </h2>

      <SupplyDocketLink
        countryId={countryId}
        stateId={stateId}
        enabled={Boolean(data.supplyDocketAvailable)}
        inline
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-5">
        <BudgetSummaryCard
          label="Revenue"
          value={revenueTotal}
          currencyCode={derivedCurrencyCode}
          countryId={countryId}
        />
        <BudgetSummaryCard
          label="Spending"
          value={spendingTotal}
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
          value={Number.isFinite(budget.balance) ? budget.balance : 0}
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

      {balanceReasons.length > 0 && (
        <WhyThisMoved
          title="Budget balance drivers"
          summary="Top regional revenue and spending lines contributing to the annual balance."
          totalDelta={netBalance}
          reasons={balanceReasons}
          defaultVisible={4}
          format={(value) => `${value >= 0 ? "+" : "-"}${formatMoney(Math.abs(value))}`}
        />
      )}

      {budget.taxRates && <IncomeTaxRates rates={budget.taxRates} />}

      {/* Revenue & Spending */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-card-border bg-card p-4">
          <h3 className="mb-3 font-medium text-foreground">Revenue sources</h3>
          <div className="space-y-2 text-body">
            {revenueLines.map(({ key, label, value }) => {
              const cgTierRates =
                key === "capitalGainsTax" && budget.taxRates
                  ? [
                      budget.taxRates.capitalGainsTaxLow,
                      budget.taxRates.capitalGainsTaxMiddle,
                      budget.taxRates.capitalGainsTaxHigh,
                    ].filter((r): r is number => typeof r === "number" && Number.isFinite(r))
                  : [];
              const taxRate =
                key === "capitalGainsTax" && cgTierRates.length > 0
                  ? cgTierRates[cgTierRates.length - 1]
                  : getNumericField(budget.taxRates, key);
              const taxBaseField = STATE_REVENUE_TO_TAX_BASE[key];
              const storedTaxBase =
                taxBaseField && budget.taxBases
                  ? (budget.taxBases as unknown as Record<string, number | undefined>)[taxBaseField]
                  : undefined;
              const taxBase =
                storedTaxBase ?? (taxRate && taxRate > 0 ? value / (taxRate / 100) : 0);
              const baseLabel = STATE_TAX_BASE_LABELS[key] ?? "Tax base";
              const check =
                key === "capitalGainsTax"
                  ? { matches: true, computed: null }
                  : checkTaxLine(value, taxRate, storedTaxBase);
              const cgTierLabel =
                cgTierRates.length === 3
                  ? `${cgTierRates[0]!.toFixed(1)}% / ${cgTierRates[1]!.toFixed(1)}% / ${cgTierRates[2]!.toFixed(1)}%`
                  : undefined;
              const rateBadgeText =
                key === "capitalGainsTax" && cgTierRates.length > 0
                  ? cgTierRates[0] === cgTierRates[cgTierRates.length - 1]
                    ? `${cgTierRates[0]!.toFixed(1)}%`
                    : `${Math.min(...cgTierRates).toFixed(1)}% to ${Math.max(...cgTierRates).toFixed(1)}%`
                  : taxRate !== undefined
                    ? `${taxRate.toFixed(1)}%`
                    : undefined;
              const tooltipContent =
                key === "capitalGainsTax" && cgTierLabel
                  ? `${baseLabel}: tiered state rates (${cgTierLabel} across low, middle, and high brackets) yielding ${formatMoney(value)}.`
                  : taxRate !== undefined
                    ? check.computed != null && !check.matches
                      ? `${baseLabel}: ${formatMoney(taxBase)} at ${taxRate.toFixed(1)}% equals ${formatMoney(check.computed)}. Booked revenue (${formatMoney(value)}) reflects the tax base recorded earlier this year.`
                      : `${baseLabel}: ${formatMoney(taxBase)} at ${taxRate.toFixed(1)}% = ${formatMoney(value)}.`
                    : "";
              return (
                <div key={key} className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-foreground">{label}</span>
                    {rateBadgeText !== undefined && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-card-muted px-1.5 py-0.5 font-mono text-body-sm tabular-nums text-muted">
                        {rateBadgeText}
                        <Tooltip
                          content={tooltipContent}
                          label={`Revenue calculation for ${label}`}
                        />
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 font-mono tabular-nums text-foreground">
                    {formatMoney(value)}
                  </span>
                </div>
              );
            })}
            <div
              data-testid="state-revenue-total"
              className="flex items-center justify-between border-t-2 border-card-border pt-2 font-semibold text-foreground"
            >
              <span>Total revenue</span>
              <span className="font-mono tabular-nums">{formatMoney(revenueTotal)}</span>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-card-border bg-card p-4">
          <h3 className="mb-3 font-medium text-foreground">Spending by category</h3>
          <div className="space-y-2 text-body">
            {spendingLines.map(({ key, label, value }) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <span className="truncate text-foreground">{label}</span>
                <span className="shrink-0 font-mono tabular-nums text-foreground">
                  {formatMoney(value)}
                </span>
              </div>
            ))}
            <div
              data-testid="state-spending-total"
              className="flex items-center justify-between border-t-2 border-card-border pt-2 font-semibold text-foreground"
            >
              <span>Total spending</span>
              <span className="font-mono tabular-nums">{formatMoney(spendingTotal)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Grants Breakdown */}
      <div className="rounded-xl border border-card-border bg-card p-4">
        <h3 className="mb-3 font-medium text-foreground">{centralGovernmentLabel} received</h3>
        <div className="space-y-2 text-body">
          {grantBreakdown.map((grant) => (
            <div key={grant.program} className="flex items-center justify-between gap-2">
              <span className="text-foreground">{grant.program}</span>
              <span className="shrink-0 font-mono tabular-nums text-foreground">
                {formatMoney(grant.amount)}
              </span>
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
