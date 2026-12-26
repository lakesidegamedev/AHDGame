"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CountryFlag } from "@/components/CountryFlag";
import { AdvisoryStrip, type CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";
import { Button } from "@/components/ui/Button";
import { CardSkeleton } from "@/components/ui/loading-skeletons";
import { Skeleton } from "@/components/ui/Skeleton";
import type { CountryId } from "@/lib/constants/countriesCore";
import { apiErrorText } from "@/lib/errors/catalog";
import type { FundingOptions } from "@/lib/frontierRaces/access";
import {
  CORPORATION_RD_PER_POINT,
  LICENCE_STRENGTH,
  SUNSET_TURNS,
} from "@/lib/frontierRaces/rules";
import type { FrontierRaceView } from "@/lib/frontierRaces/service";
import { countryUrl } from "@/lib/urls";

interface Payload {
  races: FrontierRaceView[];
  options: FundingOptions | null;
}

type StatusFilter = "all" | "open" | "pending" | "won";

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function RaceCard({
  race,
  options,
  onFunded,
}: {
  race: FrontierRaceView;
  options: FundingOptions | null;
  onFunded: () => void;
}) {
  const [points, setPoints] = useState(50);
  const [corporationId, setCorporationId] = useState(options?.corporations[0]?.id ?? "");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "success" | "error"; text: string } | null>(
    null
  );

  const selectedCorpId = corporationId || options?.corporations[0]?.id || "";
  const canFund =
    race.status === "open" &&
    options !== null &&
    (options.country !== null || options.corporations.length > 0);

  const railClass =
    race.status === "open"
      ? "border-l-2 border-l-primary"
      : race.status === "won"
        ? "border-l-2 border-l-success"
        : "border-l-2 border-l-card-border";

  const statusBadgeClass =
    race.status === "open"
      ? "border-primary/30 bg-primary/10 text-primary"
      : race.status === "won"
        ? "border-success/30 bg-success/10 text-success"
        : "border-card-border bg-card-elevated text-muted";

  const fund = async (kind: "country" | "corporation") => {
    setPending(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/frontier-races/fund", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          raceId: race.id,
          kind,
          points,
          ...(kind === "corporation" ? { corporationId: selectedCorpId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          tone: "error",
          text: apiErrorText(data, "Could not fund this programme"),
        });
        return;
      }
      setFeedback({
        tone: "success",
        text: `Funded ${data.points} points. Your total is ${data.total}.`,
      });
      onFunded();
    } catch {
      setFeedback({ tone: "error", text: "Could not reach the server" });
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      className={`rounded-xl border border-card-border bg-card p-5 shadow-card ${railClass}`}
      aria-label={race.label}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-heading font-semibold text-foreground">{race.label}</h2>
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-body-sm font-medium ${statusBadgeClass}`}
            >
              {race.status === "pending" && `Opens ${race.opensYear}`}
              {race.status === "open" && "Open"}
              {race.status === "won" && "Won"}
            </span>
          </div>
          <p className="mt-1 text-body text-muted">
            Prize: <span className="font-medium text-foreground">{race.method}</span>
          </p>
        </div>
        <div className="shrink-0 rounded-lg border border-card-border bg-card-elevated px-3 py-1.5 text-right">
          <div className="text-body-sm text-muted">Threshold</div>
          <div className="font-mono text-body font-semibold tabular-nums text-foreground">
            {race.threshold.toLocaleString()} pts to win
          </div>
        </div>
      </header>

      {race.winner && (
        <div className="mt-3 rounded-lg border border-success/30 bg-success/10 px-3.5 py-2.5 text-body text-success">
          <span className="font-semibold">{race.winner.name}</span> finished first and holds the
          method. Rivals with a real stake get a weaker licence {SUNSET_TURNS} turns later, at{" "}
          {pct(LICENCE_STRENGTH)} strength.
        </div>
      )}

      {race.leaderboard.length > 0 ? (
        <ol className="mt-4 space-y-2.5">
          {race.leaderboard.map((row) => (
            <li key={`${row.kind}:${row.id}`} className="text-body">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-5 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
                    {row.rank}.
                  </span>
                  {row.kind === "country" ? (
                    <>
                      <CountryFlag country={row.id as CountryId} size="sm" />
                      <Link
                        href={countryUrl(row.id as CountryId)}
                        className="truncate font-medium text-foreground transition-colors hover:text-primary hover:underline"
                      >
                        {row.name}
                      </Link>
                      <span className="shrink-0 rounded border border-card-border bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted">
                        Nation
                      </span>
                    </>
                  ) : (
                    <>
                      <Link
                        href={`/corporation/${row.id}`}
                        className="truncate font-medium text-foreground transition-colors hover:text-primary hover:underline"
                      >
                        {row.name}
                      </Link>
                      <span className="shrink-0 rounded border border-card-border bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted">
                        Corporation
                      </span>
                    </>
                  )}
                </div>
                <span className="shrink-0 font-mono text-body-sm font-medium tabular-nums text-foreground">
                  {row.points.toLocaleString()}{" "}
                  <span className="text-muted">({pct(row.progress)})</span>
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-track">
                <div
                  className={`h-full rounded-full transition-all ${
                    race.status === "won" && row.rank === 1 ? "bg-success" : "bg-primary"
                  }`}
                  style={{ width: `${Math.min(100, Math.round(row.progress * 100))}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-4 rounded-lg border border-card-border bg-card-muted px-3.5 py-3 text-body text-muted">
          Nobody has funded this programme yet.
        </p>
      )}

      {canFund && options && (
        <div className="mt-4 space-y-3 border-t border-card-border pt-4 text-body">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-body font-medium text-foreground">
              Points
              <input
                type="number"
                min={1}
                max={1000}
                value={points}
                onChange={(e) =>
                  setPoints(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))
                }
                className="w-24 rounded-lg border border-card-border bg-card-elevated px-2.5 py-1.5 font-mono tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
            </label>
            {options.country && (
              <span className="font-mono text-body-sm tabular-nums text-muted">
                Treasury cost:{" "}
                <strong className="text-foreground">
                  {(points * options.country.costPerPointLocal).toLocaleString()}{" "}
                  {options.country.currency}
                </strong>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {options.country && (
              <Button variant="primary" disabled={pending} onClick={() => void fund("country")}>
                Fund for {options.country.name} (treasury cost{" "}
                {(points * options.country.costPerPointLocal).toLocaleString()}{" "}
                {options.country.currency})
              </Button>
            )}
            {options.corporations.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Corporation"
                  value={selectedCorpId}
                  onChange={(e) => setCorporationId(e.target.value)}
                  className="rounded-lg border border-card-border bg-card-elevated px-2.5 py-1.5 text-body text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {options.corporations.map((corp) => (
                    <option key={corp.id} value={corp.id}>
                      {corp.name} ({Math.floor(corp.rdScore).toLocaleString()} R&amp;D)
                    </option>
                  ))}
                </select>
                <Button
                  variant="secondary"
                  disabled={pending || !selectedCorpId}
                  onClick={() => void fund("corporation")}
                >
                  Fund from R&amp;D ({(points * CORPORATION_RD_PER_POINT).toLocaleString()} points)
                </Button>
              </div>
            )}
          </div>

          {feedback && (
            <p
              role="status"
              className={`rounded-lg border px-3 py-2 text-body-sm ${
                feedback.tone === "success"
                  ? "border-success/30 bg-success/10 text-success"
                  : "border-error/30 bg-error/10 text-error"
              }`}
            >
              {feedback.text}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export function FrontierRacesClient() {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/frontier-races", { cache: "no-store" });
      if (!res.ok) throw new Error("bad status");
      setData((await res.json()) as Payload);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const races = data?.races ?? [];
    return {
      all: races.length,
      open: races.filter((r) => r.status === "open").length,
      pending: races.filter((r) => r.status === "pending").length,
      won: races.filter((r) => r.status === "won").length,
    };
  }, [data]);

  const advisories = useMemo<CountryAdvisoryItem[]>(() => {
    if (!data?.options || counts.open === 0) return [];
    const hasCountry = data.options.country !== null;
    const hasCorps = data.options.corporations.length > 0;
    if (!hasCountry && !hasCorps) return [];
    const sources: string[] = [];
    if (hasCountry) sources.push("the treasury");
    if (hasCorps) sources.push("R&D points");
    return [
      {
        id: "open-funding",
        tag: "Funding",
        tone: "info",
        summary: `${counts.open} open ${counts.open === 1 ? "programme is" : "programmes are"} ready to fund from ${sources.join(" or ")}.`,
        detail:
          "First to hit the threshold claims the method; rivals with at least a quarter of the threshold earn a weaker licence after the sunset window.",
        actionLabel: "Show open",
        onAction: () => setStatusFilter("open"),
      },
    ];
  }, [data, counts.open]);

  const visibleRaces = useMemo(() => {
    const races = data?.races ?? [];
    if (statusFilter === "all") return races;
    return races.filter((r) => r.status === statusFilter);
  }, [data, statusFilter]);

  const tabs: { id: StatusFilter; label: string; count: number }[] = [
    { id: "all", label: "All", count: counts.all },
    { id: "open", label: "Open", count: counts.open },
    { id: "pending", label: "Upcoming", count: counts.pending },
    { id: "won", label: "Completed", count: counts.won },
  ];

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
        <header className="space-y-2">
          <nav
            className="flex items-center gap-1.5 text-body-sm text-muted"
            aria-label="Breadcrumb"
          >
            <Link href="/world" className="transition-colors hover:text-foreground">
              World
            </Link>
            <span aria-hidden>/</span>
            <span className="font-medium text-foreground">Frontier programme races</span>
          </nav>
          <h1 className="text-display font-bold tracking-tight text-foreground">
            Frontier programme races
          </h1>
          <p className="max-w-3xl text-body text-muted">
            Nations fund programmes from the treasury and corporations from research points. The
            first to reach a programme&apos;s threshold takes the method and the national credit.
            Rivals that funded at least a quarter of the threshold lose some approval at home, then
            receive a weaker licence once the sunset period ends.
          </p>
        </header>

        {data && (
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border sm:grid-cols-4">
            {[
              { label: "Total programmes", value: counts.all },
              { label: "Open now", value: counts.open },
              { label: "Upcoming", value: counts.pending },
              { label: "Completed", value: counts.won },
            ].map((tile) => (
              <div key={tile.label} className="bg-card px-4 py-3">
                <div className="text-body-sm text-muted">{tile.label}</div>
                <div className="mt-1 font-mono text-heading font-semibold tabular-nums text-foreground">
                  {tile.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {advisories.length > 0 && (
          <AdvisoryStrip items={advisories} title="Actionable programmes" subtitle="" />
        )}

        {data && (
          <div
            role="tablist"
            aria-label="Filter programmes by status"
            className="flex gap-5 overflow-x-auto border-b border-card-border"
          >
            {tabs.map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-1 pb-2.5 pt-1 text-body font-medium transition-colors ${
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-body-sm tabular-nums text-muted">
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {failed && (
          <div className="rounded-xl border border-error/30 bg-error/10 p-6 text-center">
            <p className="text-body font-medium text-error">Could not load the races.</p>
            <div className="mt-3">
              <Button variant="secondary" onClick={() => void load()}>
                Retry
              </Button>
            </div>
          </div>
        )}

        {!data && !failed && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border sm:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="space-y-2 bg-card px-4 py-3">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-6 w-12" />
                </div>
              ))}
            </div>
            <CardSkeleton className="space-y-3">
              <Skeleton className="h-6 w-56" />
              <Skeleton className="h-4 w-72" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </CardSkeleton>
            <CardSkeleton className="space-y-3">
              <Skeleton className="h-6 w-48" />
              <Skeleton className="h-4 w-64" />
              <Skeleton className="h-12 w-full" />
            </CardSkeleton>
          </div>
        )}

        {data && visibleRaces.length === 0 && (
          <div className="rounded-xl border border-card-border bg-card p-8 text-center text-body text-muted">
            No programmes match this filter.
          </div>
        )}

        {data && visibleRaces.length > 0 && (
          <div className="space-y-4">
            {visibleRaces.map((race) => (
              <RaceCard key={race.id} race={race} options={data.options} onFunded={load} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
