"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { netModifierEffect, type ActiveModifier } from "@/lib/approval/activeModifier";
import { metricsApiUrl, approvalApiUrl, politicalMetricsUrl, regionApprovalUrl } from "@/lib/urls";
import { POLITICAL_METRIC_COUNTRY_IDS } from "@/lib/politicalMetrics/types";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countriesCore";
import { getCountryCode } from "@/lib/country/countryCodes";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import { getCountryRegionLabels } from "@/lib/country/countryRegionLabels";
import { ModifierList } from "@/components/approval/ModifierChip";
import { computeRegionalConditionMargin } from "@/lib/states/conditions/marginEffects";
import { mergeApprovalModifiers } from "./mergeApprovalModifiers";
import {
  displayEffect,
  listedRegionAverage,
  nationalMarginFromRegions,
  regionWeightedConditionMargins,
} from "@/lib/country/rules/approvalBreakdown";
import { NetEffectTotals } from "@/components/approval/NetEffectTotals";
import { approvalText, toneForDelta, toneText } from "@/lib/ui/tone";
import { formatPercent, formatScore } from "@/lib/ui/numbers";

interface StateApprovalEntry {
  stateId: string;
  stateName: string;
  approval: number;
  baseApproval: number;
  population?: number;
  modifiers: ActiveModifier[];
}

interface MetricsApiResponse {
  governmentApproval?: number;
  governmentApprovalBase?: number;
  governmentApprovalModifiers?: ActiveModifier[];
  stateApprovals?: StateApprovalEntry[];
  totalPopulation?: number;
}

interface ApprovalApiResponse {
  governmentApprovalBase?: number;
  governmentApproval?: number;
  history?: { turn: number; approval: number; stateAverage?: number; note?: string }[];
  modifiers?: ActiveModifier[];
  stateAverage?: number;
  nationalAdjustments?: ActiveModifier[];
}

export function historyTitle(h: {
  turn: number;
  approval: number;
  stateAverage?: number;
  note?: string;
}) {
  const base = `Turn ${h.turn}: ${formatPercent(h.approval, 1)}`;
  const detail =
    h.stateAverage == null
      ? ""
      : ` (average ${formatPercent(h.stateAverage, 1)}, national adjustments ${
          Math.round((h.approval - h.stateAverage) * 10) / 10 > 0 ? "+" : ""
        }${formatScore(Math.round((h.approval - h.stateAverage) * 10) / 10, 1)})`;
  return h.note ? `${base}${detail}. ${h.note}` : `${base}${detail}`;
}

function approvalColor(v: number) {
  return approvalText(v);
}

interface ApprovalClientProps {
  /** Server-seeded initial data so the page renders without a client round trip. */
  initialMetrics?: MetricsApiResponse | null;
  initialApproval?: ApprovalApiResponse | null;
}

export default function ApprovalClient({ initialMetrics, initialApproval }: ApprovalClientProps) {
  const t = useTranslations("layout.approval");
  const { code } = useParams<{ code: string }>();
  const rawCode = code?.toUpperCase() ?? "US";
  // Unknown country codes render the US board, which is what the page always
  // did; the slim helpers below answer for the same id.
  const country: CountryId = (COUNTRY_ORDER as readonly string[]).includes(rawCode)
    ? (rawCode as CountryId)
    : "US";
  const countryCode = getCountryCode(country);
  const countryName = getCountryDisplayName(country);
  const regionLabel = getCountryRegionLabels(country)?.singular ?? "State";

  const [metricsData, setMetricsData] = useState<MetricsApiResponse | null>(initialMetrics ?? null);
  const [approvalData, setApprovalData] = useState<ApprovalApiResponse | null>(
    initialApproval ?? null
  );
  const [error, setError] = useState<string | null>(null);
  // Seeded from the server → no initial spinner. Only show loading when we have
  // nothing to render yet and must fetch client-side.
  const [loading, setLoading] = useState(!(initialMetrics || initialApproval));
  // Skip the first client fetch when the server already provided data; the
  // country param is fixed for the lifetime of this mount (a different country
  // is a different route segment → a fresh server render).
  const skipInitialFetch = useRef(Boolean(initialMetrics || initialApproval));

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fetchOpts = { signal: AbortSignal.timeout(15_000) };
      const [metricsRes, approvalRes] = await Promise.all([
        fetch(metricsApiUrl(country), fetchOpts).then((r) => (r.ok ? r.json() : null)),
        fetch(approvalApiUrl(country), fetchOpts).then((r) => (r.ok ? r.json() : null)),
      ]);
      setMetricsData(metricsRes);
      setApprovalData(approvalRes);
      if (!metricsRes && !approvalRes) {
        setError("Failed to load data.");
      }
    } catch (err) {
      console.error("Error loading approval data:", err);
      setError("Failed to load data.");
    } finally {
      setLoading(false);
    }
  }, [country]);

  useEffect(() => {
    if (skipInitialFetch.current) {
      skipInitialFetch.current = false;
      return;
    }
    load();
  }, [load]);

  // Metric conditions come from the metrics endpoint when it has loaded; the
  // national ones the snapshot stored (address, org statements, the war block)
  // only ever arrive through the approval endpoint, so they are merged in
  // rather than lost to a preference between the two.
  const modifiers: ActiveModifier[] = mergeApprovalModifiers(
    metricsData?.governmentApprovalModifiers,
    approvalData?.modifiers
  );

  // The STORED snapshot value, not the metrics endpoint's live recompute.
  //
  // The two are different models: the snapshot is a population-weighted
  // aggregate of damped regional approval with the national providers and the
  // cabinet penalties folded in, while the metrics endpoint scores national
  // metric averages alone. The stored one is canonical — it is what the history
  // chart below plots, what the Executive page shows, and what elections
  // consume — so showing the other beside that history was already showing two
  // different numbers for the same thing. It becomes untenable once the effects
  // list includes national modifiers the recompute does not know about: the
  // chips would not add up to the figure above them.
  const governmentApproval: number | undefined =
    approvalData?.governmentApproval ?? metricsData?.governmentApproval;

  const sortedStates = metricsData?.stateApprovals
    ? [...metricsData.stateApprovals].sort((a, b) => b.approval - a.approval)
    : [];

  const history = approvalData?.history ?? [];

  // Regional conditions are already inside the state numbers; national
  // adjustments are applied after the state average. They are listed apart and
  // never summed together, so nothing is counted twice.
  const stateAverage = approvalData?.stateAverage;
  const nationalAdjustments = approvalData?.nationalAdjustments;
  const hasBreakdown = stateAverage != null && nationalAdjustments != null;
  const listed = stateAverage != null ? listedRegionAverage(sortedStates, stateAverage) : null;
  const nationalIds = new Set((nationalAdjustments ?? []).map((m) => m.id));
  const regionalModifiers = hasBreakdown
    ? modifiers.filter((m) => !nationalIds.has(m.id))
    : modifiers;
  const base = approvalData?.governmentApprovalBase ?? metricsData?.governmentApprovalBase;
  const netApproval = hasBreakdown
    ? netModifierEffect(regionalModifiers)
    : governmentApproval != null && base != null
      ? Math.round((governmentApproval - base) * 10) / 10
      : netModifierEffect(modifiers);
  const netMargin =
    nationalMarginFromRegions(sortedStates) ?? computeRegionalConditionMargin(modifiers);
  // Chips show each condition's average margin across the regions, so they add up
  // to the regional total before the per-region cap.
  const weightedMargins = regionWeightedConditionMargins(sortedStates);
  const chipModifiers =
    weightedMargins.size > 0
      ? regionalModifiers.map((m) =>
          m.source === "address" ? m : { ...m, marginEffect: weightedMargins.get(m.id) ?? 0 }
        )
      : regionalModifiers;
  const chipMarginSum =
    weightedMargins.size > 0
      ? Math.round(
          chipModifiers.reduce(
            (sum, m) => sum + (m.source === "address" ? 0 : (m.marginEffect ?? 0)),
            0
          ) * 10
        ) / 10
      : null;
  const capGap = chipMarginSum == null ? 0 : Math.round((netMargin - chipMarginSum) * 10) / 10;

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6 overflow-x-hidden">
        {/* Breadcrumb */}
        <div className="flex items-center gap-2 mb-4 text-body-sm text-muted">
          <Link
            href={`/country/${countryCode.toLowerCase()}`}
            className="hover:text-foreground transition-colors"
          >
            {countryName}
          </Link>
          <span>/</span>
          <span>Approval &amp; active effects</span>
        </div>

        <h1 className="text-heading font-bold mb-1">{countryName} Approval &amp; active effects</h1>
        <p className="text-body text-muted mb-8">
          National approval and the active conditions that adjust it, plus their effects on regional
          sector profit margins.
        </p>

        {loading && (
          <div className="rounded-xl border border-card-border bg-card p-12 text-center">
            <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        )}

        {error && !loading && (
          <div className="rounded-xl border border-card-border bg-card p-8 text-center">
            <p className="text-body text-error mb-4">{error}</p>
            <button
              onClick={load}
              className="rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-muted hover:text-foreground transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && (
          <div className="space-y-6">
            {/* Government Approval */}
            {governmentApproval != null && (
              <div className="rounded-xl border border-card-border bg-card p-6 shadow-panel">
                <div
                  className={
                    hasBreakdown
                      ? "grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] md:items-center"
                      : ""
                  }
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-body-sm font-medium text-muted">Government approval</p>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-body-sm font-medium ${
                          governmentApproval >= 55
                            ? "border-success/35 bg-success/10 text-success"
                            : governmentApproval >= 45
                              ? "border-warning/35 bg-warning/10 text-warning"
                              : "border-error/35 bg-error/10 text-error"
                        }`}
                      >
                        {governmentApproval >= 55
                          ? "Strong support"
                          : governmentApproval >= 50
                            ? "Majority approval"
                            : governmentApproval >= 40
                              ? "Contested"
                              : "Low standing"}
                      </span>
                    </div>
                    <p
                      className={`mt-2 text-display font-bold tabular-nums ${approvalColor(governmentApproval)}`}
                    >
                      {formatPercent(governmentApproval, 1)}
                    </p>
                    <div className="relative mt-3 h-2.5 w-full overflow-hidden rounded-full bg-track">
                      <div
                        className={`h-full rounded-full transition-all ${
                          governmentApproval >= 50
                            ? "bg-success"
                            : governmentApproval >= 40
                              ? "bg-warning"
                              : "bg-error"
                        }`}
                        style={{ width: `${Math.max(0, Math.min(100, governmentApproval))}%` }}
                      />
                      <div
                        className="absolute inset-y-0 w-0.5 bg-foreground/50"
                        style={{ left: "50%" }}
                        aria-hidden="true"
                      />
                    </div>
                    <p className="text-body-sm text-muted mt-3">
                      {hasBreakdown
                        ? `Population-weighted ${regionLabel.toLowerCase()} average plus national adjustments as of the latest turn.`
                        : `Population-weighted ${regionLabel.toLowerCase()} approval as of the latest turn.`}
                    </p>
                  </div>

                  {hasBreakdown && (
                    <dl className="space-y-2 rounded-xl border border-card-border bg-background/50 p-4 text-body">
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted">
                          {listed
                            ? `Weighted ${regionLabel.toLowerCase()} average`
                            : `${regionLabel} average (weighted)`}
                        </dt>
                        <dd className="tabular-nums font-semibold">
                          {formatPercent(listed?.listedAverage ?? stateAverage, 1)}
                        </dd>
                      </div>
                      {listed && Math.abs(listed.gap) >= 0.1 && (
                        <div className="flex justify-between gap-4">
                          <dt className="text-muted">Single-{regionLabel.toLowerCase()} drift</dt>
                          <dd
                            className={`tabular-nums font-medium ${toneText(toneForDelta(listed.gap))}`}
                          >
                            {listed.gap > 0 ? "+" : ""}
                            {formatScore(listed.gap, 1)}
                          </dd>
                        </div>
                      )}
                      {nationalAdjustments.map((m) => (
                        <div key={m.id} className="flex justify-between gap-4">
                          <dt className="text-muted">{m.label}</dt>
                          <dd
                            className={`tabular-nums font-medium ${toneText(toneForDelta(m.effect))}`}
                          >
                            {m.effect > 0 ? "+" : ""}
                            {displayEffect(m.effect)}
                          </dd>
                        </div>
                      ))}
                      <div className="flex justify-between gap-4 border-t border-card-border/60 pt-2">
                        <dt className="font-semibold text-foreground">National approval</dt>
                        <dd
                          className={`tabular-nums font-bold ${approvalColor(governmentApproval)}`}
                        >
                          {formatPercent(governmentApproval, 1)}
                        </dd>
                      </div>
                    </dl>
                  )}
                </div>
              </div>
            )}

            {/* Active Effects / Modifiers */}
            <div className="rounded-xl border border-card-border bg-card p-6 shadow-panel">
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-body font-semibold text-muted">
                    {hasBreakdown ? "Regional conditions" : "Active effects"}
                  </h2>
                  {hasBreakdown && (
                    <p className="mt-1 text-body-sm text-muted">
                      Already included in the {regionLabel.toLowerCase()} approval numbers, so not
                      added again at national level.
                    </p>
                  )}
                </div>
                {regionalModifiers.length > 0 && (
                  <NetEffectTotals
                    approvalLabel={hasBreakdown ? "Net regional approval" : "Net approval"}
                    netApproval={netApproval}
                    netMargin={netMargin}
                  />
                )}
              </div>
              <ModifierList modifiers={chipModifiers} emptyText="No active effects." />
              {chipMarginSum != null && (
                <p className="mt-3 text-body-sm text-muted">
                  Margin impacts are averaged across {regionLabel.toLowerCase()}, summing to{" "}
                  {chipMarginSum > 0 ? "+" : ""}
                  {formatScore(chipMarginSum, 1)} margin pts
                  {capGap !== 0
                    ? ` (capped per ${regionLabel.toLowerCase()} to a net effect of ${
                        netMargin > 0 ? "+" : ""
                      }${formatScore(netMargin, 1)} margin pts).`
                    : "."}
                </p>
              )}
              {hasBreakdown && nationalAdjustments.length > 0 && (
                <div className="mt-5 border-t border-card-border/40 pt-4">
                  <h3 className="text-body-lg font-semibold text-muted">National adjustments</h3>
                  <p className="mt-1 mb-3 text-body-sm text-muted">
                    Applied to the {regionLabel.toLowerCase()} average to give the national figure.
                  </p>
                  <ModifierList modifiers={nationalAdjustments} />
                </div>
              )}
            </div>

            {/* Turn history */}
            {history.length > 0 &&
              (() => {
                const minApp = Math.min(...history.map((h) => h.approval));
                const maxApp = Math.max(...history.map((h) => h.approval));
                const scaleMin = Math.max(0, Math.floor(minApp - 2));
                const scaleMax = Math.min(100, Math.ceil(maxApp + 2));
                const span = Math.max(1, scaleMax - scaleMin);
                const firstVal = history[0]?.approval ?? 0;
                const lastVal = history[history.length - 1]?.approval ?? 0;
                const trend = lastVal - firstVal;
                return (
                  <div className="rounded-xl border border-card-border bg-card p-6 shadow-panel">
                    <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <h2 className="text-body font-semibold text-foreground">
                          History (last {history.length} turns)
                        </h2>
                        <p className="text-body-sm text-muted tabular-nums">
                          Range: {formatPercent(minApp, 1)} to {formatPercent(maxApp, 1)}
                        </p>
                      </div>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-body-sm font-semibold tabular-nums ${
                          trend >= 0
                            ? "border-success/35 bg-success/10 text-success"
                            : "border-error/35 bg-error/10 text-error"
                        }`}
                      >
                        {trend >= 0 ? "+" : ""}
                        {formatScore(trend, 1)} over {history.length}t
                      </span>
                    </div>
                    <div className="grid grid-cols-10 items-end gap-1.5 rounded-xl border border-card-border bg-background/50 p-3 pt-4">
                      {history.map((h, i) => {
                        const pct = Math.max(0, Math.min(100, h.approval));
                        const relHeight = Math.max(18, Math.round(((pct - scaleMin) / span) * 100));
                        const color =
                          pct >= 50 ? "bg-success" : pct >= 40 ? "bg-warning" : "bg-error";
                        return (
                          <div key={i} className="flex flex-col items-center gap-1.5">
                            <span className="text-body-sm tabular-nums text-muted">
                              {formatScore(pct, 1)}
                            </span>
                            <div className="flex h-20 w-full items-end">
                              <div
                                title={historyTitle(h)}
                                className={`w-full rounded-t-md ${color} opacity-85 hover:opacity-100 transition-opacity ${
                                  h.note ? "ring-2 ring-primary ring-offset-1 ring-offset-card" : ""
                                }`}
                                style={{ height: `${relHeight}%` }}
                              />
                            </div>
                            <span className="text-body-sm tabular-nums text-muted">T{h.turn}</span>
                          </div>
                        );
                      })}
                    </div>
                    {history.some((h) => h.note) && (
                      <ul className="mt-3 space-y-1 text-body-sm text-muted">
                        {history
                          .filter((h) => h.note)
                          .map((h) => (
                            <li key={`note-${h.turn}`}>
                              <span className="font-semibold text-foreground">Turn {h.turn}:</span>{" "}
                              {h.note}
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>
                );
              })()}

            {/* State/region rankings */}
            {sortedStates.length > 0 && (
              <div className="rounded-xl border border-card-border bg-card p-6 shadow-panel">
                <h2 className="text-body font-semibold text-muted mb-4">{regionLabel} rankings</h2>
                <p className="text-body-sm text-muted mb-4">{t("rankingTargets")}</p>
                <div className="space-y-1">
                  {sortedStates.map((s, i) => {
                    const stateHref = regionApprovalUrl(country, s.stateId);
                    return (
                      <Link
                        key={s.stateId}
                        href={stateHref}
                        className="flex items-center gap-3 rounded-lg px-3 py-2.5 bg-card-muted/40 hover:bg-card-elevated/60 transition-colors"
                      >
                        <span className="text-body-sm text-muted w-6 text-right shrink-0">
                          #{i + 1}
                        </span>
                        <span className="text-body flex-1">{s.stateName}</span>
                        <span className="text-body-sm text-muted tabular-nums">
                          base {formatPercent(s.baseApproval, 0)}
                        </span>
                        <span
                          className={`text-body font-semibold tabular-nums ${approvalColor(s.approval)}`}
                        >
                          {formatPercent(s.approval, 1)}
                        </span>
                        {s.modifiers.length > 0 && (
                          <span className="text-body-sm text-muted">
                            {s.modifiers.length} effect{s.modifiers.length !== 1 ? "s" : ""}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Back nav */}
        <div className="mt-8 flex items-center gap-3 pt-4 border-t border-card-border/40">
          <Link
            href={`/country/${countryCode.toLowerCase()}`}
            className="rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-muted hover:text-foreground transition-colors"
          >
            ← {countryName} Overview
          </Link>
          {(POLITICAL_METRIC_COUNTRY_IDS as readonly string[]).includes(country) ? (
            // SP6: playables' metrics product is the political registry.
            <Link
              href={politicalMetricsUrl(country)}
              className="rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-muted hover:text-foreground transition-colors"
            >
              Political metrics
            </Link>
          ) : (
            <Link
              href={`/country/${countryCode.toLowerCase()}/metrics`}
              className="rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-muted hover:text-foreground transition-colors"
            >
              National metrics
            </Link>
          )}
        </div>
      </main>
    </div>
  );
}
