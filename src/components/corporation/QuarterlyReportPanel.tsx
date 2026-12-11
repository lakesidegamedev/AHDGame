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
  liquidCurrencyCode?: string | null;
  countryId?: string | null;
  onRefresh?: () => void;
}

type ViewMode = "latest" | "compare";

const NUMERIC_FORM_KEYS = [
  "revenue",
  "totalCosts",
  "netIncome",
  "liquidCapital",
  "totalAssets",
  "totalLiabilities",
  "equity",
  "sharePrice",
  "marketCap",
  "dividendRate",
  "dividendsPaid",
  "headcount",
] as const;

type NumericFormKey = (typeof NUMERIC_FORM_KEYS)[number];

interface ReportFormState {
  period: string;
  title: string;
  summary: string;
  revenue: string;
  totalCosts: string;
  netIncome: string;
  liquidCapital: string;
  totalAssets: string;
  totalLiabilities: string;
  equity: string;
  sharePrice: string;
  marketCap: string;
  dividendRate: string;
  dividendsPaid: string;
  headcount: string;
  highlights: string;
  risks: string;
  outlook: string;
}

const emptyForm: ReportFormState = {
  period: "",
  title: "",
  summary: "",
  revenue: "",
  totalCosts: "",
  netIncome: "",
  liquidCapital: "",
  totalAssets: "",
  totalLiabilities: "",
  equity: "",
  sharePrice: "",
  marketCap: "",
  dividendRate: "",
  dividendsPaid: "",
  headcount: "",
  highlights: "",
  risks: "",
  outlook: "",
};

const INPUT_CLASS =
  "mt-1 w-full rounded border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground focus:border-primary focus:outline-none";

function isPeriodRedundantWithTurn(period: string, turn: number): boolean {
  return period.trim().toUpperCase() === `T${turn}`;
}

// Blank numeric inputs are omitted so the server carries forward current books;
// an explicit "0" is preserved as zero.
function buildManualReportPayload(form: ReportFormState): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    summary: form.summary,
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
  if (form.period.trim().length > 0) payload.period = form.period.trim();
  if (form.title.trim().length > 0) payload.title = form.title.trim();
  for (const key of NUMERIC_FORM_KEYS) {
    const raw = form[key].trim();
    if (raw.length === 0) continue;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      payload[key] = key === "headcount" ? Math.round(parsed) : parsed;
    }
  }
  return payload;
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
  const [nextAutoTurn, setNextAutoTurn] = useState<number | null>(null);
  const [autoDue, setAutoDue] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ReportFormState>(emptyForm);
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
      const data = (await res.json()) as {
        reports?: QuarterlyReport[];
        nextAutoReportTurn?: number | null;
        autoReportDue?: boolean;
      };
      const next = Array.isArray(data.reports) ? data.reports : [];
      setReports(next);
      setNextAutoTurn(typeof data.nextAutoReportTurn === "number" ? data.nextAutoReportTurn : null);
      setAutoDue(data.autoReportDue === true);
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
        const data = (await res.json()) as {
          reports?: QuarterlyReport[];
          nextAutoReportTurn?: number | null;
          autoReportDue?: boolean;
        };
        if (cancelled) return;
        const next = Array.isArray(data.reports) ? data.reports : [];
        setReports(next);
        setNextAutoTurn(
          typeof data.nextAutoReportTurn === "number" ? data.nextAutoReportTurn : null
        );
        setAutoDue(data.autoReportDue === true);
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
      const payload = buildManualReportPayload(form);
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
  const latestReport = reports[0] ?? null;
  const recentReports = reports.slice(0, 4);
  const netMargin =
    activeReport && activeReport.revenue > 0
      ? (activeReport.netIncome / activeReport.revenue) * 100
      : null;

  const fmtPerTurn = (val: number) => t("perTurnValue", { amount: fmt(val) });
  const fmtSignedPerTurn = (val: number) => t("perTurnValue", { amount: fmtSigned(val) });

  const metaParts: string[] = [];
  if (reports.length > 0) {
    metaParts.push(t("publishedCount", { count: reports.length }));
  }
  if (nextAutoTurn != null) {
    metaParts.push(
      autoDue ? t("autoDueMeta", { turn: nextAutoTurn }) : t("nextAutoMeta", { turn: nextAutoTurn })
    );
  }
  const sectionMeta = metaParts.length > 0 ? metaParts.join(" · ") : undefined;

  const textField = (key: "period" | "title", label: string, placeholder?: string) => (
    <label className="block text-body-sm text-muted">
      {label}
      <input
        type="text"
        value={form[key]}
        placeholder={placeholder}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={INPUT_CLASS}
      />
    </label>
  );

  const numericField = (key: NumericFormKey, label: string, carryForward?: number) => (
    <label className="block text-body-sm text-muted">
      {label}
      <input
        type="number"
        value={form[key]}
        placeholder={
          carryForward != null ? String(Math.round(carryForward)) : t("carryForwardPlaceholder")
        }
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={`${INPUT_CLASS} font-mono tabular-nums`}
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
    <DenseSection title={t("title")} help={t("help")} meta={sectionMeta} actions={headerActions}>
      {showForm && isCeo && (
        <div className="my-2 space-y-4 rounded-lg border border-card-border bg-card-elevated/30 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-card-border pb-2">
            <div>
              <span className="text-body font-semibold text-foreground">{t("formTitle")}</span>
              <p className="mt-0.5 text-body-sm text-muted">{t("formCarryForwardNote")}</p>
            </div>
            <SmallButton onClick={() => setShowForm(false)}>{t("cancel")}</SmallButton>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {textField("period", t("formPeriod"))}
            {textField("title", t("formHeading"))}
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
            {numericField("revenue", t("revenuePerTurn"), latestReport?.revenue)}
            {numericField("totalCosts", t("costsPerTurn"), latestReport?.totalCosts)}
            {numericField("netIncome", t("netIncomePerTurn"), latestReport?.netIncome)}
            {numericField("liquidCapital", t("liquidCapital"), latestReport?.liquidCapital)}
            {numericField("totalAssets", t("totalAssets"), latestReport?.totalAssets)}
            {numericField(
              "totalLiabilities",
              t("totalLiabilities"),
              latestReport?.totalLiabilities
            )}
            {numericField("equity", t("equity"), latestReport?.equity)}
            {numericField("sharePrice", t("sharePrice"), latestReport?.sharePrice)}
            {numericField("marketCap", t("marketCap"), latestReport?.marketCap)}
            {numericField("dividendRate", t("formDividendRate"), latestReport?.dividendRate)}
            {numericField("dividendsPaid", t("dividendsPaidPerTurn"), latestReport?.dividendsPaid)}
            {numericField("headcount", t("headcount"), latestReport?.headcount)}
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

          {!detailsOpen ? (
            <>
              <div className="grid grid-cols-2 border-b border-card-border/60 md:grid-cols-4 md:divide-x md:divide-card-border/60">
                <div className="py-3 pr-4">
                  <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
                    {t("revenuePerTurn")}
                  </div>
                  <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
                    {fmtPerTurn(activeReport.revenue)}
                  </div>
                  <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
                    {t("costsHint", { amount: fmtPerTurn(activeReport.totalCosts) })}
                  </div>
                </div>

                <div className="py-3 pl-3 md:px-4">
                  <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
                    {t("netIncomePerTurn")}
                  </div>
                  <div
                    className={`mt-1 font-mono text-body-lg font-semibold tabular-nums ${signTone(
                      activeReport.netIncome
                    )}`}
                  >
                    {fmtSignedPerTurn(activeReport.netIncome)}
                  </div>
                  <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
                    {netMargin != null
                      ? t("marginHint", { pct: formatScore(netMargin, 1) })
                      : t("dividendsHint", { amount: fmtPerTurn(activeReport.dividendsPaid) })}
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
            </>
          ) : (
            <div className="space-y-4 pt-3">
              {activeReport.summary.trim().length > 0 && (
                <p className="text-body-sm text-muted">{activeReport.summary}</p>
              )}
              <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                    {t("incomeSection")}
                  </div>
                  <KVList>
                    <KVRow label={t("revenue")} value={fmtPerTurn(activeReport.revenue)} />
                    <KVRow label={t("costs")} value={fmtPerTurn(activeReport.totalCosts)} />
                    <KVRow
                      lead
                      accent={toneOfSign(activeReport.netIncome)}
                      label={t("netIncome")}
                      value={
                        <span className={signTone(activeReport.netIncome)}>
                          {fmtSignedPerTurn(activeReport.netIncome)}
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
                    <KVRow
                      label={t("dividendsPaid")}
                      value={fmtPerTurn(activeReport.dividendsPaid)}
                    />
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
                    {
                      label: t("revenuePerTurn"),
                      render: (r: QuarterlyReport) => fmt(r.revenue),
                    },
                    {
                      label: t("costsPerTurn"),
                      render: (r: QuarterlyReport) => fmt(r.totalCosts),
                    },
                    {
                      label: t("netIncomePerTurn"),
                      tone: (r: QuarterlyReport) => signTone(r.netIncome),
                      render: (r: QuarterlyReport) => fmtSigned(r.netIncome),
                    },
                    {
                      label: t("dividendsPaidPerTurn"),
                      render: (r: QuarterlyReport) => fmt(r.dividendsPaid),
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
