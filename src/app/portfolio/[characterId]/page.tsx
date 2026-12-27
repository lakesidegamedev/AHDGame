"use client";

import { personalPortfolioNetWorth } from "@/lib/portfolio/rules/netWorth";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Skeleton } from "@/components/ui/Skeleton";
import BackButton from "@/components/BackButton";
import { PortfolioChart } from "@/components/charts/PortfolioChart";
import { toneForDelta, toneText } from "@/lib/ui/tone";
import { PortfolioBreakdownChart } from "@/components/charts/PortfolioBreakdownChart";
import { SovereignBondHoldingsPanel } from "@/components/portfolio/SovereignBondHoldingsPanel";
import {
  StocksTable,
  BondsTable,
  type Holding,
  type BondHolding,
} from "@/components/portfolio/HoldingsTables";
import type { CurrencyCode } from "@/lib/constants/currencies";

interface HistoryPoint {
  turn: number;
  totalValue: number;
  netValue?: number;
  stockValue?: number;
  bondValue?: number;
  cashValue?: number;
  liquidCashValue?: number;
  savingsCashValue?: number;
  locDebtValue?: number;
  /** FX snapshot at the time of recording — keeps charts honest across rate moves. */
  exchangeRatesSnapshot?: Partial<Record<CurrencyCode, number>>;
}

type Tab = "stocks" | "bonds";
type ChartView = "total" | "breakdown";
type SeriesView = "total" | "stocks" | "bonds" | "cash" | "savings";

export default function CharacterPortfolioPage() {
  const { formatAmount } = useCurrency();
  const params = useParams();
  const characterId = params.characterId as string;

  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [bondHoldings, setBondHoldings] = useState<BondHolding[]>([]);
  const [totalValue, setTotalValue] = useState(0);
  const [totalBondValue, setTotalBondValue] = useState(0);
  const [totalBondIncomePerTurn, setTotalBondIncomePerTurn] = useState(0);
  const [cashOnHand, setCashOnHand] = useState(0);
  const [totalFundValue, setTotalFundValue] = useState(0);
  const [incomeTaxDebtValue, setIncomeTaxDebtValue] = useState(0);
  const [locDebtValue, setLocDebtValue] = useState(0);
  const [characterName, setCharacterName] = useState("");
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("stocks");
  const [chartView, setChartView] = useState<ChartView>("total");
  const [seriesView, setSeriesView] = useState<SeriesView>("total");

  useEffect(() => {
    if (!characterId) return;

    fetch(`/api/character/${characterId}/portfolio`)
      .then(async (r) => {
        if (!r.ok) {
          if (r.status === 404) {
            throw new Error("Character not found");
          }
          throw new Error("Failed to load portfolio");
        }
        return r.json();
      })
      .then((data) => {
        setHoldings(data.holdings || []);
        setBondHoldings(data.bondHoldings || []);
        setTotalValue(data.totalValue || 0);
        setTotalBondValue(data.totalBondValue || 0);
        setTotalBondIncomePerTurn(data.totalBondIncomePerTurn || 0);
        setCashOnHand(data.cashOnHand || 0);
        setLocDebtValue(data.locDebtValue || 0);
        setTotalFundValue(data.totalFundValue || 0);
        setIncomeTaxDebtValue(data.incomeTaxDebtValue || 0);
        setCharacterName(data.characterName || "");
        setHistory(data.history || []);
      })
      .catch((err) => {
        setError(err.message);
      })
      .finally(() => setLoading(false));
  }, [characterId]);

  const combinedTotal = personalPortfolioNetWorth({
    stockValue: totalValue,
    bondValue: totalBondValue,
    fundValue: totalFundValue,
    cashValue: cashOnHand,
    loanDebt: locDebtValue,
    incomeTaxDebt: incomeTaxDebtValue,
  });

  if (loading) {
    return (
      <div className="min-h-screen bg-background pb-16 pt-8" data-replay-block>
        <div className="mx-auto max-w-5xl px-4 space-y-8">
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-96 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-background pb-16" data-replay-block>
        <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-8">
          <BackButton fallbackHref={`/character/${characterId}`} fallbackLabel="Profile" />
          <div className="mt-8 rounded-xl border border-card-border bg-card p-8 text-center">
            <p className="text-error">{error}</p>
            <Link
              href={`/character/${characterId}`}
              className="mt-4 inline-block text-primary hover:underline"
            >
              Back to profile
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pb-16" data-replay-block>
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        <div className="space-y-4">
          <BackButton fallbackHref={`/character/${characterId}`} fallbackLabel="Profile" />
          <div className="rounded-xl border border-card-border bg-card shadow-sm overflow-hidden">
            <div className="bg-card-elevated px-6 py-6 border-b border-card-border">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div>
                  <h1 className="text-heading font-bold text-foreground tracking-tight">
                    {characterName ? `${characterName}'s Portfolio` : "Portfolio"}
                  </h1>
                  <p className="text-muted">Investment holdings and assets</p>
                </div>
                <div className="flex flex-col items-end">
                  <span className="text-body-sm font-medium text-muted">Total net worth</span>
                  <span className="text-display font-bold text-foreground tabular-nums tracking-tight">
                    {formatAmount(combinedTotal)}
                  </span>
                </div>
              </div>
            </div>

            {/* Itemized breakdown so Total Net Worth reconciles:
                stocks + bonds + cash on hand - loans. */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 divide-y sm:divide-y-0 sm:divide-x divide-card-border">
              <div className="p-3.5 lg:p-4">
                <span className="block text-body-sm text-muted">Index funds</span>
                <span className="mt-1 block text-body-lg font-bold whitespace-nowrap tabular-nums">
                  {formatAmount(totalFundValue)}
                </span>
              </div>
              <div className="p-3.5 lg:p-4">
                <span className="block text-body-sm text-muted">Unpaid income tax</span>
                <span className="mt-1 block text-body-lg font-bold whitespace-nowrap tabular-nums">
                  {formatAmount(-incomeTaxDebtValue)}
                </span>
              </div>
              <div className="p-3.5 lg:p-4">
                <span className="block text-body-sm font-medium text-muted mb-1">
                  Stock holdings
                </span>
                <span className="block text-body-lg font-bold text-foreground whitespace-nowrap tabular-nums">
                  {formatAmount(totalValue)}
                </span>
              </div>
              <div className="p-3.5 lg:p-4">
                <span className="block text-body-sm font-medium text-muted mb-1">
                  Bond holdings
                </span>
                <span className="block text-body-lg font-bold text-foreground whitespace-nowrap tabular-nums">
                  {formatAmount(totalBondValue)}
                </span>
              </div>
              <div className="p-3.5 lg:p-4">
                <span className="block text-body-sm font-medium text-muted mb-1">Cash on hand</span>
                <span className="block text-body-lg font-bold text-foreground whitespace-nowrap tabular-nums">
                  {formatAmount(cashOnHand)}
                </span>
              </div>
              <div className="p-3.5 lg:p-4">
                <span className="block text-body-sm font-medium text-muted mb-1">Loans</span>
                <span
                  className={`block text-body-lg font-bold whitespace-nowrap tabular-nums ${
                    locDebtValue > 0 ? "text-error" : "text-foreground"
                  }`}
                >
                  {locDebtValue > 0 ? `-${formatAmount(locDebtValue)}` : formatAmount(0)}
                </span>
              </div>
              <div className="p-3.5 lg:p-4">
                <span className="block text-body-sm font-medium text-muted mb-1">Bond income</span>
                <span
                  className={`block text-body-lg font-bold whitespace-nowrap tabular-nums ${toneText(toneForDelta(totalBondIncomePerTurn))}`}
                >
                  {totalBondIncomePerTurn > 0 ? "+" : ""}
                  {formatAmount(totalBondIncomePerTurn)}/turn
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Portfolio Chart */}
        {history.length >= 2 && (
          <div className="rounded-xl border border-card-border bg-card p-6 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-body font-semibold text-foreground">
                  Portfolio value over time
                </h2>
                <p className="text-body-sm text-muted">
                  {chartView === "total"
                    ? seriesView === "total"
                      ? "Total net worth history"
                      : seriesView === "savings"
                        ? "High-yield savings balance history (internal units)"
                        : `${seriesView.charAt(0).toUpperCase() + seriesView.slice(1)} value history`
                    : "Breakdown of stocks, bonds, and cash"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-card-border bg-card-elevated p-0.5">
                  <button
                    onClick={() => setChartView("total")}
                    className={`px-2.5 py-1 text-body-sm font-medium rounded-md transition-colors ${
                      chartView === "total"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    Net worth
                  </button>
                  <button
                    onClick={() => setChartView("breakdown")}
                    className={`px-2.5 py-1 text-body-sm font-medium rounded-md transition-colors ${
                      chartView === "breakdown"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    Breakdown
                  </button>
                </div>
                {chartView === "total" && (
                  <>
                    <span className="hidden h-5 w-px bg-card-border sm:inline-block" aria-hidden />
                    <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-card-border bg-card-elevated p-0.5">
                      <button
                        onClick={() => setSeriesView("total")}
                        className={`px-2.5 py-1 text-body-sm font-medium rounded-md transition-colors ${
                          seriesView === "total"
                            ? "bg-primary text-primary-foreground"
                            : "text-muted hover:text-foreground"
                        }`}
                      >
                        All assets
                      </button>
                      <button
                        onClick={() => setSeriesView("stocks")}
                        className={`px-2.5 py-1 text-body-sm font-medium rounded-md transition-colors ${
                          seriesView === "stocks"
                            ? "border border-success/40 bg-success/15 text-success"
                            : "text-muted hover:text-foreground"
                        }`}
                      >
                        Stocks
                      </button>
                      <button
                        onClick={() => setSeriesView("bonds")}
                        className={`px-2.5 py-1 text-body-sm font-medium rounded-md transition-colors ${
                          seriesView === "bonds"
                            ? "border border-warning/40 bg-warning/15 text-warning"
                            : "text-muted hover:text-foreground"
                        }`}
                      >
                        Bonds
                      </button>
                      <button
                        onClick={() => setSeriesView("cash")}
                        className={`px-2.5 py-1 text-body-sm font-medium rounded-md transition-colors ${
                          seriesView === "cash"
                            ? "border border-info/40 bg-info/15 text-info"
                            : "text-muted hover:text-foreground"
                        }`}
                      >
                        Cash
                      </button>
                      <button
                        onClick={() => setSeriesView("savings")}
                        className={`px-2.5 py-1 text-body-sm font-medium rounded-md transition-colors ${
                          seriesView === "savings"
                            ? "bg-primary text-primary-foreground"
                            : "text-muted hover:text-foreground"
                        }`}
                      >
                        Savings
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
            {chartView === "total" ? (
              <PortfolioChart history={history} view={seriesView} />
            ) : (
              <PortfolioBreakdownChart history={history} />
            )}
          </div>
        )}

        <div className="space-y-6">
          <div className="border-b border-card-border">
            <nav className="-mb-px flex gap-6 overflow-x-auto" aria-label="Tabs">
              <button
                onClick={() => setActiveTab("stocks")}
                className={`rounded-full transition-colors 
                  shrink-0 whitespace-nowrap py-1.5 px-3 text-body font-medium transition-colors
                  ${
                    activeTab === "stocks"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:text-foreground hover:bg-card-elevated"
                  }
                `}
              >
                Stocks
                <span className="ml-2 rounded-full bg-card-elevated px-2 py-0.5 text-body-sm text-muted">
                  {holdings.length}
                </span>
              </button>
              <button
                onClick={() => setActiveTab("bonds")}
                className={`rounded-full transition-colors 
                  shrink-0 whitespace-nowrap py-1.5 px-3 text-body font-medium transition-colors
                  ${
                    activeTab === "bonds"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:text-foreground hover:bg-card-elevated"
                  }
                `}
              >
                Bonds
                <span className="ml-2 rounded-full bg-card-elevated px-2 py-0.5 text-body-sm text-muted">
                  {bondHoldings.length}
                </span>
              </button>
            </nav>
          </div>

          <div className="min-h-[400px] space-y-6">
            {activeTab === "stocks" && (
              // Read-only view: the public endpoint doesn't expose cost basis,
              // so the avg-cost / unrealized P&L columns are hidden.
              <StocksTable holdings={holdings} showCostBasis={false} />
            )}

            {/* Phase 3 sovereign-default: per-country sovereign-holdings demand contribution. */}
            {activeTab === "bonds" && <SovereignBondHoldingsPanel characterId={characterId} />}

            {activeTab === "bonds" && (
              <BondsTable
                bondHoldings={bondHoldings}
                totalBondIncomePerTurn={totalBondIncomePerTurn}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
