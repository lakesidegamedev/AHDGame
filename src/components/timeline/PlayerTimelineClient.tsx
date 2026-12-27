"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useHasSession } from "@/contexts/AuthDataContext";
import { formatCount } from "@/lib/ui/numbers";
import { toneBg, toneText } from "@/lib/ui/tone";
import { filterTimelineItems, summarizeTimelineCounts } from "@/lib/timeline/rules/timelineRules";
import type {
  PlayerTimelineResponse,
  TimelineCategory,
  TimelineItem,
  TimelineRole,
  TimelineStatus,
} from "@/lib/timeline/types";

function statusTone(
  status: TimelineStatus
): "warning" | "action" | "neutral" | "over-limit" | "gain" {
  switch (status) {
    case "action_required":
      return "warning";
    case "stalled":
      return "over-limit";
    case "completed":
      return "gain";
    case "in_progress":
      return "action";
    case "waiting":
    default:
      return "neutral";
  }
}

function ProgressBar({ item }: { item: TimelineItem }) {
  if (!item.progress || item.progress.total <= 0) return null;
  const pct = Math.max(
    0,
    Math.min(100, Math.round((item.progress.completed / item.progress.total) * 100))
  );
  return (
    <div className="mt-2">
      <div className="mb-1 flex items-center justify-between text-body-sm text-muted">
        <span>{item.progress.summary}</span>
        <span className="tabular-nums font-medium">{pct}%</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-track">
        <div
          className="h-full rounded-full bg-primary transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export function PlayerTimelineClient({ initial }: { initial?: PlayerTimelineResponse }) {
  const t = useTranslations("profile.timeline");
  const hasSession = useHasSession();
  const [data, setData] = useState<PlayerTimelineResponse | null>(initial ?? null);
  const [loading, setLoading] = useState(!initial && hasSession);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<TimelineRole | "all">("all");
  const [category, setCategory] = useState<TimelineCategory | "all">("all");
  const [corporationId, setCorporationId] = useState<string>("all");
  const [status, setStatus] = useState<TimelineStatus | "all">("all");
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch("/api/timeline", { cache: "no-store" });
      if (res.status === 401) {
        setError(t("signInRequired"));
        return;
      }
      if (!res.ok) {
        setError(t("loadError"));
        return;
      }
      const next = (await res.json()) as PlayerTimelineResponse;
      setData(next);
    } catch {
      setError(t("loadError"));
    } finally {
      setRefreshing(false);
    }
  }, [t]);

  useEffect(() => {
    if (initial || !hasSession) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/timeline", { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 401) {
          setError(t("signInRequired"));
          return;
        }
        if (!res.ok) {
          setError(t("loadError"));
          return;
        }
        const next = (await res.json()) as PlayerTimelineResponse;
        if (!cancelled) setData(next);
      } catch {
        if (!cancelled) setError(t("loadError"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initial, hasSession, t]);

  if (!initial && !hasSession) {
    return (
      <div className="space-y-4">
        <h1 className="text-display font-bold tracking-tight text-foreground">{t("title")}</h1>
        <div className="rounded-xl border border-card-border bg-card p-6 text-body text-muted">
          <p>{t("signInRequired")}</p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-lg bg-card" />
        <div className="h-24 animate-pulse rounded-xl bg-card" />
        <div className="h-40 animate-pulse rounded-xl bg-card" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <h1 className="text-display font-bold tracking-tight text-foreground">{t("title")}</h1>
        <div className="rounded-xl border border-card-border bg-card p-6 text-body text-muted">
          <p>{error ?? t("loadError")}</p>
        </div>
      </div>
    );
  }

  const baseScopedItems = filterTimelineItems(data.items, {
    role,
    category: "all",
    corporationId,
    status: "all",
  });
  const categoryScopedItems = filterTimelineItems(data.items, {
    role,
    category,
    corporationId,
    status: "all",
  });
  const visibleItems = filterTimelineItems(data.items, {
    role,
    category,
    corporationId,
    status,
  });
  const kpiCounts = summarizeTimelineCounts(categoryScopedItems);
  const categoryTabs: Array<{ key: TimelineCategory | "all"; label: string; count: number }> = [
    { key: "all", label: t("allCategories"), count: baseScopedItems.length },
    {
      key: "politics",
      label: t("categories.politics"),
      count: baseScopedItems.filter((item) => item.category === "politics").length,
    },
    {
      key: "markets",
      label: t("categories.markets"),
      count: baseScopedItems.filter((item) => item.category === "markets").length,
    },
    {
      key: "construction",
      label: t("categories.construction"),
      count: baseScopedItems.filter((item) => item.category === "construction").length,
    },
    {
      key: "government",
      label: t("categories.government"),
      count: baseScopedItems.filter((item) => item.category === "government").length,
    },
  ];
  const statusTiles: Array<{
    key: Exclude<TimelineStatus, "waiting">;
    label: string;
    count: number;
    tone: "warning" | "action" | "over-limit" | "gain";
    accentBorder: string;
  }> = [
    {
      key: "action_required",
      label: t("summaryActionRequired"),
      count: kpiCounts.actionRequired,
      tone: "warning",
      accentBorder: "border-t-warning",
    },
    {
      key: "in_progress",
      label: t("summaryInProgress"),
      count: kpiCounts.inProgress,
      tone: "action",
      accentBorder: "border-t-info",
    },
    {
      key: "stalled",
      label: t("summaryStalled"),
      count: kpiCounts.stalled,
      tone: "over-limit",
      accentBorder: "border-t-error",
    },
    {
      key: "completed",
      label: t("summaryCompleted"),
      count: kpiCounts.completed,
      tone: "gain",
      accentBorder: "border-t-success",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-display font-bold tracking-tight text-foreground">{t("title")}</h1>
          <p className="mt-1 text-body text-muted">{t("subtitle", { turn: data.currentTurn })}</p>
        </div>
        <button
          type="button"
          onClick={() => void handleRefresh()}
          disabled={refreshing}
          className="rounded-lg border border-card-border bg-card px-3.5 py-2 text-body-sm font-medium text-foreground shadow-card transition-colors hover:bg-card-elevated disabled:opacity-50"
        >
          {refreshing ? t("refreshing") : t("refresh")}
        </button>
      </div>

      {/* Interactive KPI summary strip */}
      <div
        role="group"
        aria-label={t("filterStatus")}
        className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border shadow-card sm:grid-cols-4"
      >
        {statusTiles.map((tile) => {
          const active = status === tile.key;
          return (
            <button
              key={tile.key}
              type="button"
              aria-pressed={active}
              onClick={() => setStatus((prev) => (prev === tile.key ? "all" : tile.key))}
              className={`border-t-2 px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                active
                  ? `${tile.accentBorder} bg-primary/5`
                  : "border-t-transparent bg-card hover:bg-card-elevated/60"
              }`}
            >
              <div className="text-body-sm text-muted">{tile.label}</div>
              <div
                className={`mt-1 font-mono text-heading font-bold tabular-nums ${toneText(tile.tone)}`}
              >
                {formatCount(tile.count)}
              </div>
            </button>
          );
        })}
      </div>

      {/* Category underline tabs */}
      <div
        role="tablist"
        aria-label={t("filterCategory")}
        className="flex flex-wrap gap-x-6 gap-y-2 border-b border-card-border"
      >
        {categoryTabs.map((tab) => {
          const isActive = category === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setCategory(tab.key)}
              className={`-mb-px inline-flex items-center gap-2 border-b-2 pb-2.5 text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                isActive
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:text-foreground"
              }`}
            >
              <span>{tab.label}</span>
              <span className="font-mono text-body-sm tabular-nums text-muted">
                {formatCount(tab.count)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Secondary filters */}
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-card-border bg-card p-4 shadow-card">
        <label className="flex flex-col gap-1 text-body-sm text-muted">
          <span>{t("filterRole")}</span>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as TimelineRole | "all")}
            className="rounded-lg border border-card-border bg-card-elevated px-2.5 py-1.5 text-body-sm text-foreground"
          >
            <option value="all">{t("allRoles")}</option>
            <option value="personal">{t("roles.personal")}</option>
            <option value="office">{t("roles.office")}</option>
            <option value="corporation">{t("roles.corporation")}</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-body-sm text-muted">
          <span>{t("filterStatus")}</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as TimelineStatus | "all")}
            className="rounded-lg border border-card-border bg-card-elevated px-2.5 py-1.5 text-body-sm text-foreground"
          >
            <option value="all">{t("allStatuses")}</option>
            <option value="action_required">{t("statuses.action_required")}</option>
            <option value="in_progress">{t("statuses.in_progress")}</option>
            <option value="waiting">{t("statuses.waiting")}</option>
            <option value="stalled">{t("statuses.stalled")}</option>
            <option value="completed">{t("statuses.completed")}</option>
          </select>
        </label>

        {data.corporations.length > 0 && (
          <label className="flex flex-col gap-1 text-body-sm text-muted">
            <span>{t("filterCorporation")}</span>
            <select
              value={corporationId}
              onChange={(e) => setCorporationId(e.target.value)}
              className="rounded-lg border border-card-border bg-card-elevated px-2.5 py-1.5 text-body-sm text-foreground"
            >
              <option value="all">{t("allCorporations")}</option>
              {data.corporations.map((corp) => (
                <option key={corp.id} value={corp.id}>
                  {corp.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <span className="ml-auto font-mono text-body-sm tabular-nums text-muted">
          {formatCount(visibleItems.length)} / {formatCount(kpiCounts.total)}
        </span>
      </div>

      {/* Items */}
      {visibleItems.length === 0 ? (
        <div className="rounded-xl border border-card-border bg-card p-6 text-center text-body text-muted shadow-card">
          {t("empty")}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleItems.map((item) => {
            const tone = statusTone(item.status);
            const urgencyRail =
              item.status === "action_required"
                ? "border-l-2 border-l-warning"
                : item.status === "stalled"
                  ? "border-l-2 border-l-error"
                  : "";
            return (
              <div
                key={item.id}
                className={`rounded-xl border border-card-border bg-card p-4 shadow-card transition-colors hover:border-primary/40 ${urgencyRail}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-body-sm">
                      <span
                        className={`rounded-full px-2 py-0.5 text-body-sm font-semibold ${toneBg(tone)} ${toneText(tone)}`}
                      >
                        {t(`statuses.${item.status}`)}
                      </span>
                      <span className="text-muted">{t(`categories.${item.category}`)}</span>
                      <span className="text-muted">· {item.ownerLabel}</span>
                    </div>
                    <h2 className="mt-1.5 text-body-lg font-semibold text-foreground">
                      <Link href={item.href} className="hover:text-primary hover:underline">
                        {item.title}
                      </Link>
                    </h2>
                    {item.subtitle && (
                      <p className="mt-0.5 text-body-sm text-muted">{item.subtitle}</p>
                    )}
                    {item.warningNote && (
                      <p className={`mt-1 text-body-sm font-medium ${toneText("over-limit")}`}>
                        {item.warningNote}
                      </p>
                    )}
                    <ProgressBar item={item} />
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <span className="rounded-lg border border-card-border bg-card-elevated px-2.5 py-1 font-mono text-body-sm font-medium tabular-nums text-foreground">
                      {item.milestoneLabel}
                    </span>
                    <Link
                      href={item.href}
                      className="text-body-sm font-medium text-primary hover:underline"
                    >
                      {item.actionRequired ? t("actNow") : t("viewDetails")} →
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
