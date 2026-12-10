"use client";

import { useState, useEffect } from "react";

import { useGameClock } from "@/contexts/useGameClock";
import { toneBg, toneText } from "@/lib/ui/tone";
import { DenseSection, InlineStatus, SmallButton } from "./dense/DenseKit";

interface QuarterlyReport {
  id: string;
  period: string;
  publishedTurn: number;
  publishedAt: string;
  publishedBy: string;
  title: string;
  summary: string;
  revenue: number;
  totalCosts: number;
  netIncome: number;
  liquidCapital: number;
  totalAssets: number;
  totalLiabilities: number;
  equity: number;
  sharePrice: number;
  marketCap: number;
  dividendRate: number;
  dividendsPaid: number;
  headcount: number;
  operatingCashFlow?: number;
  investingCashFlow?: number;
  financingCashFlow?: number;
  netCashChange?: number;
  basicEps?: number;
  dilutedEps?: number;
  openingEquity?: number;
  closingEquity?: number;
  contingentLiabilities?: number;
  auditorStatus?: string;
  accountingPoliciesNote?: string;
  resultsOfOperations?: string;
  liquidityAndCapitalResources?: string;
  materialChangesInFinancialCondition?: string;
  highlights: string[];
  risks: string[];
  outlook: string;
}

interface Props {
  corporationId: string;
  isCeo?: boolean;
  onRefresh?: () => void;
}

function money(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export default function QuarterlyReportPanel({ corporationId }: Props) {
  const [reports, setReports] = useState<QuarterlyReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const clock = useGameClock();
  const latest = reports[0];
  const latestOutdated =
    !!latest && clock.currentTurn > 0 && latest.publishedTurn + 12 <= clock.currentTurn;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/corporations/${corporationId}/quarterly-reports`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error("load failed");
        const data = (await res.json()) as { reports: QuarterlyReport[] };
        if (cancelled) return;
        setReports(data.reports ?? []);
        setIndex(0);
      } catch {
        if (!cancelled) setError("Could not load quarterly reports.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [corporationId]);

  const current = reports[index];
  const isNewest = index === 0;
  const isOlder = reports.length > 1 && index > 0;

  return (
    <DenseSection title="Quarterly Reports" meta={`${reports.length} published`}>
      <p className="text-body text-muted">
        Quarterly reports are generated automatically every 12 turns from earned revenue and
        earnings history.
      </p>

      {loading && <p className="text-body-sm text-muted">Loading reports...</p>}

      {!loading && reports.length === 0 && (
        <p className="text-body text-muted italic">No quarterly reports published yet.</p>
      )}

      {current && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SmallButton
                tone="default"
                disabled={index >= reports.length - 1}
                onClick={() => setIndex((i) => Math.min(reports.length - 1, i + 1))}
              >
                Older
              </SmallButton>
              <SmallButton
                tone="default"
                disabled={index <= 0}
                onClick={() => setIndex((i) => Math.max(0, i - 1))}
              >
                Newer
              </SmallButton>
            </div>
            <div className="flex items-center gap-2 text-body-sm">
              {isNewest ? (
                latestOutdated ? (
                  <span
                    className={`rounded px-2 py-0.5 ${toneBg("warning")} ${toneText("warning")}`}
                  >
                    Outdated: new report available
                  </span>
                ) : (
                  <span className={`rounded px-2 py-0.5 ${toneBg("gain")} ${toneText("gain")}`}>
                    Newest
                  </span>
                )
              ) : (
                <span className={`rounded px-2 py-0.5 ${toneBg("neutral")} ${toneText("neutral")}`}>
                  Older report
                </span>
              )}
              {isOlder && <span className="text-muted">Viewing an older report</span>}
            </div>
          </div>

          <div className="rounded-lg border border-card-border bg-card p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-body-sm font-medium text-primary">{current.period}</span>
                <h4 className="text-body font-medium text-foreground">{current.title}</h4>
              </div>
              <span className="text-body-sm text-muted">
                T{current.publishedTurn} · {current.publishedBy}
              </span>
            </div>
            <p className="text-body-sm text-muted">{current.summary}</p>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="text-body-sm text-primary underline"
            >
              {expanded ? "Hide details" : "Show details"}
            </button>
            {expanded && (
              <div className="space-y-2 border-t border-card-border pt-2 text-body-sm">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <div>Revenue: {money(current.revenue)}</div>
                  <div>Costs: {money(current.totalCosts)}</div>
                  <div>Net income: {money(current.netIncome)}</div>
                  <div>Liquid capital: {money(current.liquidCapital)}</div>
                  <div>Total assets: {money(current.totalAssets)}</div>
                  <div>Liabilities: {money(current.totalLiabilities)}</div>
                  <div>Equity: {money(current.equity)}</div>
                  <div>Share price: {money(current.sharePrice)}</div>
                  <div>Market cap: {money(current.marketCap)}</div>
                  <div>Dividend rate: {current.dividendRate}%</div>
                  <div>Dividends paid: {money(current.dividendsPaid)}</div>
                  <div>Headcount: {current.headcount}</div>
                  <div>Operating cash flow (est.): {money(current.operatingCashFlow ?? 0)}</div>
                  <div>Investing cash flow (measured): {money(current.investingCashFlow ?? 0)}</div>
                  <div>Financing cash flow (measured): {money(current.financingCashFlow ?? 0)}</div>
                  <div>Net cash change: {money(current.netCashChange ?? 0)}</div>
                  <div>Basic EPS: {money(current.basicEps ?? 0)}</div>
                  <div>Diluted EPS: {money(current.dilutedEps ?? 0)}</div>
                  <div>Opening equity: {money(current.openingEquity ?? 0)}</div>
                  <div>Closing equity: {money(current.closingEquity ?? current.equity ?? 0)}</div>
                  <div>Contingent liabilities: {money(current.contingentLiabilities ?? 0)}</div>
                  <div>Auditor status: {current.auditorStatus ?? "unaudited"}</div>
                </div>
                <div className="text-muted text-body-sm">
                  Operating cash flow absorbs working capital and non-cash items such as
                  depreciation, which are not tracked separately. Investing and financing are
                  measured from balance sheet changes and dividends. Rows sum to net cash change.
                </div>
                {current.accountingPoliciesNote && (
                  <div>
                    <p className="font-medium text-foreground">Accounting policies</p>
                    <p className="text-muted">{current.accountingPoliciesNote}</p>
                  </div>
                )}
                {current.resultsOfOperations && (
                  <div>
                    <p className="font-medium text-foreground">Results of operations</p>
                    <p className="text-muted">{current.resultsOfOperations}</p>
                  </div>
                )}
                {current.liquidityAndCapitalResources && (
                  <div>
                    <p className="font-medium text-foreground">Liquidity and capital resources</p>
                    <p className="text-muted">{current.liquidityAndCapitalResources}</p>
                  </div>
                )}
                {current.materialChangesInFinancialCondition && (
                  <div>
                    <p className="font-medium text-foreground">
                      Material changes in financial condition
                    </p>
                    <p className="text-muted">{current.materialChangesInFinancialCondition}</p>
                  </div>
                )}

                {current.highlights.length > 0 && (
                  <div>
                    <p className="font-medium text-foreground">Highlights</p>
                    <ul className="list-disc pl-5 text-muted">
                      {current.highlights.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {current.risks.length > 0 && (
                  <div>
                    <p className="font-medium text-foreground">Risks</p>
                    <ul className="list-disc pl-5 text-muted">
                      {current.risks.map((rk, i) => (
                        <li key={i}>{rk}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {current.outlook && (
                  <div>
                    <p className="font-medium text-foreground">Outlook</p>
                    <p className="text-muted">{current.outlook}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <InlineStatus message={error} tone="error" />
    </DenseSection>
  );
}
