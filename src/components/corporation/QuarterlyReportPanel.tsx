"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";

import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount, formatPercent, formatScore } from "@/lib/ui/numbers";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import {
  DenseSection,
  InlineStatus,
  KVList,
  KVRow,
  Segmented,
  SmallButton,
  TableScroll,
  Td,
  Th,
  signTone,
  useCorpMoney,
} from "./dense/DenseKit";
import { DivergingBar, toneOfSign } from "./dense/InlineViz";

export interface QuarterlyReport {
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
  liquidCurrencyCode?: string | null;
  countryId?: string | null;
  onRefresh?: () => void;
}

type ViewMode = "latest" | "compare";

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

const INPUT_CLASS =
  "mt-1 w-full rounded border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground focus:border-primary focus:outline-none";

function isPeriodRedundantWithTurn(period: string, turn: number): boolean {
  return period.trim().toUpperCase() === `T${turn}`;
}

export default function QuarterlyReportPanel({
  corporationId,
  isCeo,
  liquidCurrencyCode,
  countryId,
  onRefresh,
}: Props) {
  const t = useTranslations("corporations.quarterlyReports");
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const money = useCorpMoney(liquidCurrencyCode, countryId);
  const { fmt, fmtSigned, fmtPrice } = money;

  const [reports, setReports] = useState<QuarterlyReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("latest");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/corporations/${corporationId}/quarterly-reports`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("load failed");
      const data = (await res.json()) as { reports?: QuarterlyReport[] };
      const next = Array.isArray(data.reports) ? data.reports : [];
      setReports(next);
      setError("");
      setSelectedId((prev) =>
        prev && next.some((r) => r.id === prev) ? prev : (next[0]?.id ?? null)
      );
    } catch {
      setError(tRef.current("loadError"));
    } finally {
      setLoading(false);
    }
  }, [corporationId]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const res = await fetch(`/api/corporations/${corporationId}/quarterly-reports`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error("load failed");
        const data = (await res.json()) as { reports?: QuarterlyReport[] };
        if (cancelled) return;
        const next = Array.isArray(data.reports) ? data.reports : [];
        setReports(next);
        setError("");
        setSelectedId((prev) =>
          prev && next.some((r) => r.id === prev) ? prev : (next[0]?.id ?? null)
        );
      } catch {
        if (!cancelled) setError(tRef.current("loadError"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [corporationId]);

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
        setError(apiErrorText(data, t("publishError")));
        return;
      }
      setForm(emptyForm);
      setShowForm(false);
      setViewMode("latest");
      await load();
      onRefresh?.();
    } catch {
      setError(t("networkError"));
    } finally {
      setSaving(false);
    }
  }

  async function autoGenerate() {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/corporations/${corporationId}/quarterly-reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auto: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiErrorText(data, t("generateError")));
        return;
      }
      setViewMode("latest");
      await load();
      onRefresh?.();
    } catch {
      setError(t("networkError"));
    } finally {
      setSaving(false);
    }
  }

  // Non-CEOs should not see an empty or loading placeholder cluttering Overview when no filings exist.
  if (!isCeo && reports.length === 0 && !error) {
    return null;
  }

  const activeReport = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;
  const recentReports = reports.slice(0, 4);
  const netMargin =
    activeReport && activeReport.revenue > 0
      ? (activeReport.netIncome / activeReport.revenue) * 100
      : null;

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
        className={INPUT_CLASS}
      />
    </label>
  );

  const headerActions = (
    <>
      {reports.length > 1 && !showForm && (
        <Segmented
          ariaLabel={t("viewModeAria")}
          options={[
            { value: "latest" as const, label: t("viewLatest") },
            { value: "compare" as const, label: t("viewCompare") },
          ]}
          value={viewMode}
          onChange={setViewMode}
        />
      )}
      {isCeo && !showForm && (
        <>
          <SmallButton disabled={saving} onClick={() => void autoGenerate()}>
            {saving ? t("generating") : t("autoGenerate")}
          </SmallButton>
          <SmallButton tone="primary" onClick={() => setShowForm(true)}>
            {t("publish")}
          </SmallButton>
        </>
      )}
    </>
  );

  return (
    <DenseSection
      title={t("title")}
      help={t("help")}
      meta={reports.length > 0 ? t("publishedCount", { count: reports.length }) : undefined}
      actions={headerActions}
    >
      {showForm && isCeo && (
        <div className="my-2 space-y-4 rounded-lg border border-card-border bg-card-elevated/30 p-4">
          <div className="flex items-center justify-between gap-2 border-b border-card-border pb-2">
            <span className="text-body font-semibold text-foreground">{t("formTitle")}</span>
            <SmallButton onClick={() => setShowForm(false)}>{t("cancel")}</SmallButton>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {field("period", t("formPeriod"))}
            {field("title", t("formHeading"))}
          </div>

          <label className="block text-body-sm text-muted">
            {t("formSummary")}
            <textarea
              value={form.summary}
              onChange={(e) => setForm((f) => ({ ...f, summary: e.target.value }))}
              rows={2}
              className={INPUT_CLASS}
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-3">
            {field("revenue", t("revenue"), "number")}
            {field("totalCosts", t("costs"), "number")}
            {field("netIncome", t("netIncome"), "number")}
            {field("liquidCapital", t("liquidCapital"), "number")}
            {field("totalAssets", t("totalAssets"), "number")}
            {field("totalLiabilities", t("totalLiabilities"), "number")}
            {field("equity", t("equity"), "number")}
            {field("sharePrice", t("sharePrice"), "number")}
            {field("marketCap", t("marketCap"), "number")}
            {field("dividendRate", t("formDividendRate"), "number")}
            {field("dividendsPaid", t("dividendsPaid"), "number")}
            {field("headcount", t("headcount"), "number")}
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <label className="block text-body-sm text-muted">
              {t("formHighlights")}
              <textarea
                value={form.highlights}
                onChange={(e) => setForm((f) => ({ ...f, highlights: e.target.value }))}
                rows={3}
                className={INPUT_CLASS}
              />
            </label>
            <label className="block text-body-sm text-muted">
              {t("formRisks")}
              <textarea
                value={form.risks}
                onChange={(e) => setForm((f) => ({ ...f, risks: e.target.value }))}
                rows={3}
                className={INPUT_CLASS}
              />
            </label>
            <label className="block text-body-sm text-muted">
              {t("formOutlook")}
              <textarea
                value={form.outlook}
                onChange={(e) => setForm((f) => ({ ...f, outlook: e.target.value }))}
                rows={3}
                className={INPUT_CLASS}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <SmallButton tone="primary" disabled={saving} onClick={() => void publish()}>
              {saving ? t("publishing") : t("publish")}
            </SmallButton>
            <SmallButton onClick={() => setShowForm(false)}>{t("cancel")}</SmallButton>
          </div>
        </div>
      )}

      {loading && reports.length === 0 && (
        <p className="py-2 text-body-sm text-muted">{t("loading")}</p>
      )}

      {!loading && reports.length === 0 && isCeo && !showForm && (
        <p className="py-2 text-body-sm text-muted">{t("emptyCeo")}</p>
      )}

      {viewMode === "latest" && activeReport && (
        <div className="pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border/60 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex shrink-0 items-center rounded border border-card-border bg-card-elevated px-2 py-0.5 font-mono text-body-sm font-semibold tabular-nums text-foreground">
                {activeReport.period}
              </span>
              <span className="truncate text-body font-medium text-foreground">
                {activeReport.title}
              </span>
              <span className="text-body-sm text-muted">
                {isPeriodRedundantWithTurn(activeReport.period, activeReport.publishedTurn)
                  ? activeReport.publishedBy
                  : t("publishedMeta", {
                      turn: activeReport.publishedTurn,
                      author: activeReport.publishedBy,
                    })}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {reports.length > 1 && (
                <div
                  role="group"
                  aria-label={t("periodSelectAria")}
                  className={`${PILL_TRACK} h-7 shrink-0`}
                >
                  {recentReports.map((r) => {
                    const active = r.id === activeReport.id;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedId(r.id)}
                        className={`h-6 px-2 font-mono text-body-sm tabular-nums ${pillClass(active)}`}
                      >
                        {r.period}
                      </button>
                    );
                  })}
                </div>
              )}
              <SmallButton
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                {detailsOpen ? t("hideStatement") : t("fullStatement")}
              </SmallButton>
            </div>
          </div>

          <div className="grid grid-cols-2 border-b border-card-border/60 md:grid-cols-4 md:divide-x md:divide-card-border/60">
            <div className="py-3 pr-4">
              <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
                {t("revenue")}
              </div>
              <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
                {fmt(activeReport.revenue)}
              </div>
              <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
                {t("costsHint", { amount: fmt(activeReport.totalCosts) })}
              </div>
            </div>

            <div className="py-3 pl-3 md:px-4">
              <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
                {t("netIncome")}
              </div>
              <div
                className={`mt-1 font-mono text-body-lg font-semibold tabular-nums ${signTone(
                  activeReport.netIncome
                )}`}
              >
                {fmtSigned(activeReport.netIncome)}
              </div>
              <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
                {netMargin != null
                  ? t("marginHint", { pct: formatScore(netMargin, 1) })
                  : t("dividendsHint", { amount: fmt(activeReport.dividendsPaid) })}
              </div>
            </div>

            <div className="border-t border-card-border/60 py-3 pr-4 md:border-t-0 md:px-4">
              <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
                {t("equity")}
              </div>
              <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
                {fmt(activeReport.equity)}
              </div>
              <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
                {t("cashHint", { amount: fmt(activeReport.liquidCapital) })}
              </div>
            </div>

            <div className="border-t border-card-border/60 py-3 pl-3 md:border-t-0 md:pl-4">
              <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
                {t("marketCap")}
              </div>
              <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
                {fmt(activeReport.marketCap)}
              </div>
              <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
                {activeReport.dividendRate > 0
                  ? t("sharePriceDivHint", {
                      price: fmtPrice(activeReport.sharePrice),
                      rate: activeReport.dividendRate,
                    })
                  : t("sharePriceHint", { price: fmtPrice(activeReport.sharePrice) })}
              </div>
            </div>
          </div>

          {activeReport.summary.trim().length > 0 && (
            <p className="pt-2.5 text-body-sm text-muted">{activeReport.summary}</p>
          )}

          {detailsOpen && (
            <div className="space-y-4 pt-3">
              <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                    {t("incomeSection")}
                  </div>
                  <KVList>
                    <KVRow label={t("revenue")} value={fmt(activeReport.revenue)} />
                    <KVRow label={t("costs")} value={fmt(activeReport.totalCosts)} />
                    <KVRow
                      lead
                      accent={toneOfSign(activeReport.netIncome)}
                      label={t("netIncome")}
                      value={
                        <span className={signTone(activeReport.netIncome)}>
                          {fmtSigned(activeReport.netIncome)}
                        </span>
                      }
                    />
                    {netMargin != null && (
                      <KVRow
                        label={t("margin")}
                        mark={<DivergingBar value={netMargin} />}
                        value={
                          <span className={signTone(netMargin)}>{formatPercent(netMargin, 1)}</span>
                        }
                      />
                    )}
                    <KVRow label={t("dividendRate")} value={`${activeReport.dividendRate}%`} />
                    <KVRow label={t("dividendsPaid")} value={fmt(activeReport.dividendsPaid)} />
                  </KVList>
                </div>

                <div>
                  <div className="mb-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                    {t("balanceSection")}
                  </div>
                  <KVList>
                    <KVRow label={t("liquidCapital")} value={fmt(activeReport.liquidCapital)} />
                    <KVRow label={t("totalAssets")} value={fmt(activeReport.totalAssets)} />
                    <KVRow
                      label={t("totalLiabilities")}
                      value={fmt(activeReport.totalLiabilities)}
                    />
                    <KVRow lead label={t("equity")} value={fmt(activeReport.equity)} />
                    <KVRow label={t("sharePrice")} value={fmtPrice(activeReport.sharePrice)} />
                    <KVRow label={t("marketCap")} value={fmt(activeReport.marketCap)} />
                    <KVRow label={t("headcount")} value={formatCount(activeReport.headcount)} />
                  </KVList>
                </div>
              </div>

              {(activeReport.highlights.length > 0 ||
                activeReport.risks.length > 0 ||
                activeReport.outlook.trim().length > 0) && (
                <div className="grid gap-4 border-t border-card-border/60 pt-3 md:grid-cols-3">
                  {activeReport.highlights.length > 0 && (
                    <div>
                      <div className="mb-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                        {t("highlights")}
                      </div>
                      <ul className="space-y-1 text-body-sm text-foreground">
                        {activeReport.highlights.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {activeReport.risks.length > 0 && (
                    <div>
                      <div className="mb-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                        {t("risks")}
                      </div>
                      <ul className="space-y-1 text-body-sm text-foreground">
                        {activeReport.risks.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {activeReport.outlook.trim().length > 0 && (
                    <div>
                      <div className="mb-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                        {t("outlook")}
                      </div>
                      <p className="text-body-sm text-foreground">{activeReport.outlook}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {viewMode === "compare" && recentReports.length > 1 && (
        <div className="pt-1">
          <TableScroll>
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <Th>{t("metric")}</Th>
                  {recentReports.map((r) => (
                    <Th key={r.id} align="right">
                      {r.period}
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    { label: t("revenue"), render: (r: QuarterlyReport) => fmt(r.revenue) },
                    { label: t("costs"), render: (r: QuarterlyReport) => fmt(r.totalCosts) },
                    {
                      label: t("netIncome"),
                      tone: (r: QuarterlyReport) => signTone(r.netIncome),
                      render: (r: QuarterlyReport) => fmtSigned(r.netIncome),
                    },
                    {
                      label: t("liquidCapital"),
                      render: (r: QuarterlyReport) => fmt(r.liquidCapital),
                    },
                    {
                      label: t("totalAssets"),
                      render: (r: QuarterlyReport) => fmt(r.totalAssets),
                    },
                    {
                      label: t("totalLiabilities"),
                      render: (r: QuarterlyReport) => fmt(r.totalLiabilities),
                    },
                    { label: t("equity"), render: (r: QuarterlyReport) => fmt(r.equity) },
                    {
                      label: t("sharePrice"),
                      render: (r: QuarterlyReport) => fmtPrice(r.sharePrice),
                    },
                    { label: t("marketCap"), render: (r: QuarterlyReport) => fmt(r.marketCap) },
                    {
                      label: t("dividendRate"),
                      render: (r: QuarterlyReport) => `${r.dividendRate}%`,
                    },
                    {
                      label: t("dividendsPaid"),
                      render: (r: QuarterlyReport) => fmt(r.dividendsPaid),
                    },
                    {
                      label: t("headcount"),
                      render: (r: QuarterlyReport) => formatCount(r.headcount),
                    },
                  ] as Array<{
                    label: string;
                    tone?: (r: QuarterlyReport) => string;
                    render: (r: QuarterlyReport) => string;
                  }>
                ).map((row) => (
                  <tr
                    key={row.label}
                    className="even:bg-card-border/[0.07] hover:bg-card-elevated/40"
                  >
                    <Td className="text-muted">{row.label}</Td>
                    {recentReports.map((r) => (
                      <Td key={r.id} align="right" className={row.tone?.(r) ?? ""}>
                        {row.render(r)}
                      </Td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </div>
      )}

      <InlineStatus message={error} tone="error" className="pt-2" />
    </DenseSection>
  );
}
