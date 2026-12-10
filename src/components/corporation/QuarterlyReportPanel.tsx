"use client";

import { useState, useEffect, useCallback } from "react";

import { apiErrorText } from "@/lib/errors/catalog";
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
  highlights: string[];
  risks: string[];
  outlook: string;
}

interface Props {
  corporationId: string;
  isCeo: boolean;
  onRefresh: () => void;
}

const emptyForm = {
  period: "",
  title: "",
  summary: "",
  revenue: 0,
  totalCosts: 0,
  netIncome: 0,
  liquidCapital: 0,
  totalAssets: 0,
  totalLiabilities: 0,
  equity: 0,
  sharePrice: 0,
  marketCap: 0,
  dividendRate: 0,
  dividendsPaid: 0,
  headcount: 0,
  highlights: "",
  risks: "",
  outlook: "",
};

function money(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export default function QuarterlyReportPanel({ corporationId, isCeo, onRefresh }: Props) {
  const [reports, setReports] = useState<QuarterlyReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/corporations/${corporationId}/quarterly-reports`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("load failed");
      const data = (await res.json()) as { reports: QuarterlyReport[] };
      setReports(data.reports ?? []);
    } catch {
      setError("Could not load quarterly reports.");
    } finally {
      setLoading(false);
    }
  }, [corporationId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function publish() {
    setSaving(true);
    setError("");
    try {
      const payload = {
        period: form.period,
        title: form.title,
        summary: form.summary,
        revenue: Number(form.revenue) || 0,
        totalCosts: Number(form.totalCosts) || 0,
        netIncome: Number(form.netIncome) || 0,
        liquidCapital: Number(form.liquidCapital) || 0,
        totalAssets: Number(form.totalAssets) || 0,
        totalLiabilities: Number(form.totalLiabilities) || 0,
        equity: Number(form.equity) || 0,
        sharePrice: Number(form.sharePrice) || 0,
        marketCap: Number(form.marketCap) || 0,
        dividendRate: Number(form.dividendRate) || 0,
        dividendsPaid: Number(form.dividendsPaid) || 0,
        headcount: Number(form.headcount) || 0,
        highlights: form.highlights
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        risks: form.risks
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        outlook: form.outlook,
      };
      const res = await fetch(`/api/corporations/${corporationId}/quarterly-reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiErrorText(data, "Could not publish the report."));
        return;
      }
      setForm(emptyForm);
      setShowForm(false);
      await load();
      onRefresh();
    } catch {
      setError("Network error.");
    } finally {
      setSaving(false);
    }
  }

  const field = (key: keyof typeof emptyForm, label: string, type: string = "text") => (
    <label className="block text-body-sm text-muted">
      {label}
      <input
        type={type}
        value={form[key] as string | number}
        onChange={(e) =>
          setForm((f) => ({
            ...f,
            [key]: type === "number" ? Number(e.target.value) : e.target.value,
          }))
        }
        className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1.5 text-foreground"
      />
    </label>
  );

  return (
    <DenseSection title="Quarterly Reports" meta={`${reports.length} published`}>
      <p className="text-body text-muted">
        The CEO publishes quarterly reports so shareholders and investors can track revenue, costs,
        assets, liabilities, and outlook.
      </p>

      {isCeo && (
        <div className="space-y-2">
          {!showForm ? (
            <div className="flex flex-wrap gap-2">
              <SmallButton tone="primary" onClick={() => setShowForm(true)}>
                Publish quarterly report
              </SmallButton>
              <SmallButton
                tone="default"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  setError("");
                  try {
                    const res = await fetch(
                      `/api/corporations/${corporationId}/quarterly-reports`,
                      {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ auto: true }),
                      }
                    );
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) {
                      setError(apiErrorText(data, "Could not generate the report."));
                      return;
                    }
                    await load();
                    onRefresh();
                  } catch {
                    setError("Network error.");
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {saving ? "Generating..." : "Auto-generate report"}
              </SmallButton>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-card-border bg-card p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {field("period", "Period (e.g. Q1 2026)")}
                {field("title", "Title")}
              </div>
              <label className="block text-body-sm text-muted">
                Summary
                <textarea
                  value={form.summary}
                  onChange={(e) => setForm((f) => ({ ...f, summary: e.target.value }))}
                  rows={3}
                  className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1.5 text-foreground"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-3">
                {field("revenue", "Revenue", "number")}
                {field("totalCosts", "Total costs", "number")}
                {field("netIncome", "Net income", "number")}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {field("liquidCapital", "Liquid capital", "number")}
                {field("totalAssets", "Total assets", "number")}
                {field("totalLiabilities", "Total liabilities", "number")}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {field("equity", "Equity", "number")}
                {field("sharePrice", "Share price", "number")}
                {field("marketCap", "Market cap", "number")}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {field("dividendRate", "Dividend rate %", "number")}
                {field("dividendsPaid", "Dividends paid", "number")}
                {field("headcount", "Headcount", "number")}
              </div>
              <label className="block text-body-sm text-muted">
                Highlights (one per line)
                <textarea
                  value={form.highlights}
                  onChange={(e) => setForm((f) => ({ ...f, highlights: e.target.value }))}
                  rows={3}
                  className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1.5 text-foreground"
                />
              </label>
              <label className="block text-body-sm text-muted">
                Risks (one per line)
                <textarea
                  value={form.risks}
                  onChange={(e) => setForm((f) => ({ ...f, risks: e.target.value }))}
                  rows={3}
                  className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1.5 text-foreground"
                />
              </label>
              <label className="block text-body-sm text-muted">
                Outlook
                <textarea
                  value={form.outlook}
                  onChange={(e) => setForm((f) => ({ ...f, outlook: e.target.value }))}
                  rows={3}
                  className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1.5 text-foreground"
                />
              </label>
              <div className="flex gap-2">
                <SmallButton tone="primary" disabled={saving} onClick={() => void publish()}>
                  {saving ? "Publishing..." : "Publish"}
                </SmallButton>
                <SmallButton tone="default" onClick={() => setShowForm(false)}>
                  Cancel
                </SmallButton>
              </div>
              <InlineStatus message={error} tone="error" />
            </div>
          )}
        </div>
      )}

      {loading && <p className="text-body-sm text-muted">Loading reports...</p>}

      {reports.length > 1 && (
        <div className="overflow-x-auto rounded-lg border border-card-border">
          <table className="w-full text-body-sm">
            <thead>
              <tr className="bg-card-border/15">
                <th className="px-2 py-1 text-left text-muted">Metric</th>
                {reports.slice(0, 4).map((r) => (
                  <th key={r.id} className="px-2 py-1 text-right text-muted">
                    {r.period}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[
                { label: "Revenue", get: (r: QuarterlyReport) => r.revenue },
                { label: "Total costs", get: (r: QuarterlyReport) => r.totalCosts },
                { label: "Net income", get: (r: QuarterlyReport) => r.netIncome },
                { label: "Liquid capital", get: (r: QuarterlyReport) => r.liquidCapital },
                { label: "Total assets", get: (r: QuarterlyReport) => r.totalAssets },
                { label: "Liabilities", get: (r: QuarterlyReport) => r.totalLiabilities },
                { label: "Equity", get: (r: QuarterlyReport) => r.equity },
                { label: "Share price", get: (r: QuarterlyReport) => r.sharePrice },
                { label: "Market cap", get: (r: QuarterlyReport) => r.marketCap },
                { label: "Dividend rate %", get: (r: QuarterlyReport) => r.dividendRate },
                { label: "Dividends paid", get: (r: QuarterlyReport) => r.dividendsPaid },
                { label: "Headcount", get: (r: QuarterlyReport) => r.headcount },
              ].map((row) => (
                <tr key={row.label} className="border-t border-card-border">
                  <td className="px-2 py-1 text-muted">{row.label}</td>
                  {reports.slice(0, 4).map((r) => {
                    const v = row.get(r);
                    const isMoney =
                      row.label !== "Dividend rate %" && row.label !== "Headcount";
                    const abs = Math.abs(v);
                    let scale = 1;
                    let unit = "";
                    if (abs >= 1_000_000_000) {
                      scale = 1_000_000_000;
                      unit = "B";
                    } else if (abs >= 1_000_000) {
                      scale = 1_000_000;
                      unit = "M";
                    } else if (abs >= 1_000) {
                      scale = 1_000;
                      unit = "K";
                    }
                    const shown = isMoney
                      ? (v / scale).toFixed(2) + (unit ? " " + unit : "")
                      : Math.round(v).toLocaleString();
                    return (
                      <td key={r.id} className="px-2 py-1 text-right tabular-nums">
                        {shown}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="space-y-3">
        {reports.map((r) => (
          <div key={r.id} className="rounded-lg border border-card-border bg-card p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-body-sm font-medium text-primary">{r.period}</span>
                <h4 className="text-body font-medium text-foreground">{r.title}</h4>
              </div>
              <span className="text-body-sm text-muted">
                T{r.publishedTurn} · {r.publishedBy}
              </span>
            </div>
            <p className="text-body-sm text-muted">{r.summary}</p>
            <button
              type="button"
              onClick={() => setExpanded(expanded === r.id ? null : r.id)}
              className="text-body-sm text-primary underline"
            >
              {expanded === r.id ? "Hide details" : "Show details"}
            </button>
            {expanded === r.id && (
              <div className="space-y-2 border-t border-card-border pt-2 text-body-sm">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <div>Revenue: {money(r.revenue)}</div>
                  <div>Costs: {money(r.totalCosts)}</div>
                  <div>Net income: {money(r.netIncome)}</div>
                  <div>Liquid capital: {money(r.liquidCapital)}</div>
                  <div>Total assets: {money(r.totalAssets)}</div>
                  <div>Liabilities: {money(r.totalLiabilities)}</div>
                  <div>Equity: {money(r.equity)}</div>
                  <div>Share price: {money(r.sharePrice)}</div>
                  <div>Market cap: {money(r.marketCap)}</div>
                  <div>Dividend rate: {r.dividendRate}%</div>
                  <div>Dividends paid: {money(r.dividendsPaid)}</div>
                  <div>Headcount: {r.headcount}</div>
                </div>
                {r.highlights.length > 0 && (
                  <div>
                    <p className="font-medium text-foreground">Highlights</p>
                    <ul className="list-disc pl-5 text-muted">
                      {r.highlights.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {r.risks.length > 0 && (
                  <div>
                    <p className="font-medium text-foreground">Risks</p>
                    <ul className="list-disc pl-5 text-muted">
                      {r.risks.map((rk, i) => (
                        <li key={i}>{rk}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {r.outlook && (
                  <div>
                    <p className="font-medium text-foreground">Outlook</p>
                    <p className="text-muted">{r.outlook}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        {reports.length === 0 && !loading && (
          <p className="text-body text-muted italic">No quarterly reports published yet.</p>
        )}
      </div>
      <InlineStatus message={error} tone="error" />
    </DenseSection>
  );
}
