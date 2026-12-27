"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { AdvisoryStrip, type CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";
import { HeroImage } from "@/components/HeroImage";
import { CardSkeleton } from "@/components/ui/loading-skeletons";
import { HeroStatsStrip } from "@/components/ui/HeroStatsStrip";
import { Skeleton } from "@/components/ui/Skeleton";
import { ActiveSovereignBailoutsPanel } from "@/components/imf/ActiveSovereignBailoutsPanel";
import { PendingBoardOverridesPanel } from "@/components/imf/PendingBoardOverridesPanel";
import { GlobalBondMarketDemandPanel } from "@/components/imf/GlobalBondMarketDemandPanel";
import { fetchJson, HttpError } from "@/lib/observability/fetchJson";

type ImfOfficial = { characterId: string; name: string; sequentialId: number | null };

interface OverviewResponse {
  currentTurn: number | null;
  imfCorp: {
    id: string;
    sequentialId: number | null;
    liquidCapital: number;
    liquidCurrencyCode: string;
  } | null;
  boardMembers: ImfOfficial[];
  managingDirector: ImfOfficial | null;
  viewerIsBoardMember: boolean;
  viewerIsManagingDirector: boolean;
  totalReceivedAnchor: number;
  activeSovereignBailouts: Array<{
    countryCode: string;
    principalOutstanding: number;
    annualRate: number;
    amortizationTurnsRemaining: number;
    incomeCaptureFraction: number;
    cumulativePaidAnchor: number;
    crisisChoice: string | null;
    recoveryStartedAt: { turn: number } | null;
  }>;
  pendingBoardOverrides: Array<{
    countryCode: string;
    windowEndAtRealtimeMs: number;
    windowEndAtTurn: number | null;
    crisisChoice: string | null;
    facilityTerms: { principal: number; annualRate: number; incomeCaptureFraction: number };
  }>;
}

function formatCapital(value: number, code: string): string {
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${code} ${(value / 1e12).toFixed(1)}T`;
  if (abs >= 1e9) return `${code} ${(value / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${code} ${(value / 1e6).toFixed(1)}M`;
  return `${code} ${value.toFixed(0)}`;
}

export function ImfInternationalPageClient() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const overview = await fetchJson<OverviewResponse>("/api/imf/overview", {
          feature: "imf-overview",
        });
        if (!cancelled) setData(overview);
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof HttpError
              ? `Failed to load (${e.status})`
              : e instanceof Error
                ? e.message
                : "Failed to load"
          );
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (error)
    return (
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <ImfHero data={null} />
        <p className="rounded-xl border border-error/30 bg-error/10 p-4 text-body text-error">
          {error}
        </p>
      </div>
    );
  if (!data)
    return (
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <ImfHero data={null} />
        {/* Bailouts / board overrides / bond demand panel skeletons */}
        {[1, 2, 3].map((i) => (
          <CardSkeleton key={i} className="min-h-[140px] space-y-3">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </CardSkeleton>
        ))}
      </div>
    );

  const totalPrincipalOutstanding = data.activeSovereignBailouts.reduce(
    (sum, bailout) => sum + bailout.principalOutstanding,
    0
  );
  const boardAdvisories: CountryAdvisoryItem[] =
    data.viewerIsBoardMember && data.pendingBoardOverrides.length > 0
      ? [
          {
            id: "imf-pending-board-overrides",
            tag: "Board",
            tone: "warning",
            summary: `${data.pendingBoardOverrides.length} sovereign bailout${
              data.pendingBoardOverrides.length === 1 ? " awaits" : "s await"
            } your IMF board decision before the review window closes.`,
            actionLabel: "Review decisions",
            href: "#imf-board-decisions",
          },
        ]
      : [];

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <ImfHero data={data} />
      {boardAdvisories.length > 0 && <AdvisoryStrip items={boardAdvisories} />}
      <section
        aria-label="IMF sovereign facility summary"
        className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border shadow-card sm:grid-cols-3"
      >
        <div className="bg-card px-4 py-3">
          <div className="text-body-sm text-muted">Active bailouts</div>
          <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
            {data.activeSovereignBailouts.length}
          </div>
        </div>
        <div className="bg-card px-4 py-3">
          <div className="text-body-sm text-muted">Total principal outstanding</div>
          <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
            {formatCapital(totalPrincipalOutstanding, "USD")}
          </div>
        </div>
        <div className="bg-card px-4 py-3">
          <div className="text-body-sm text-muted">Pending board decisions</div>
          <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
            {data.pendingBoardOverrides.length}
          </div>
        </div>
      </section>
      <PendingBoardOverridesPanel
        overrides={data.pendingBoardOverrides}
        currentTurn={data.currentTurn}
        isBoardMember={data.viewerIsBoardMember}
        isManagingDirector={data.viewerIsManagingDirector}
        onActioned={() => {
          window.location.reload();
        }}
      />
      <ActiveSovereignBailoutsPanel bailouts={data.activeSovereignBailouts} />
      <GlobalBondMarketDemandPanel />
    </div>
  );
}

function ImfHero({ data }: { data: OverviewResponse | null }) {
  const liquid = data?.imfCorp
    ? formatCapital(data.imfCorp.liquidCapital, data.imfCorp.liquidCurrencyCode)
    : null;
  const board = data?.boardMembers ?? [];
  return (
    <header className="relative overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
      <div className="relative h-[175px] w-full sm:h-[220px]">
        <HeroImage
          src="/api/images/hero/imf"
          alt="IMF headquarters"
          fill
          className="object-cover object-[center_45%]"
          sizes="(max-width: 1280px) 100vw, 1280px"
          priority
        />
        <div
          className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent"
          aria-hidden
        />
        <div className="absolute inset-0 flex flex-col justify-end px-6 pb-6 sm:px-8 sm:pb-8">
          <div className="flex items-center gap-3">
            <Image
              src="/api/images/hero/imf-logo"
              alt="IMF logo"
              width={48}
              height={48}
              className="h-10 w-10 rounded-md bg-white/95 p-1 ring-1 ring-white/30 shadow sm:h-12 sm:w-12"
              unoptimized
              onError={(e) => {
                // Hide gracefully if the logo asset fails to load.
                (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
              }}
            />
            <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-display">
              International Monetary Fund
            </h1>
            {data?.imfCorp ? (
              <Link
                href={`/corporation/${data.imfCorp.sequentialId ?? data.imfCorp.id}`}
                className="ml-1 inline-flex items-center gap-1 rounded-full border border-white/30 bg-black/70 px-2.5 py-1 text-body-sm font-medium text-white/95 transition-colors hover:bg-black/50"
                title="Open IMF corporation page"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-3 w-3"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden
                >
                  <path d="M11 3a1 1 0 100 2h2.586l-6.293 6.293a1 1 0 101.414 1.414L15 6.414V9a1 1 0 102 0V4a1 1 0 00-1-1h-5z" />
                  <path d="M5 5a2 2 0 00-2 2v8a2 2 0 002 2h8a2 2 0 002-2v-3a1 1 0 10-2 0v3H5V7h3a1 1 0 000-2H5z" />
                </svg>
                Corporation page
              </Link>
            ) : null}
          </div>
          <p className="mt-2 max-w-2xl text-body text-white/90 drop-shadow sm:text-body-lg">
            Sovereign-bailout facility, board oversight, and global crisis response.
          </p>
        </div>
      </div>

      <HeroStatsStrip variant="overlay">
        <div className="flex min-w-[140px] flex-col justify-between p-4">
          <span className="text-body-sm font-medium text-muted">Liquid capital</span>
          <span className="font-mono text-heading font-bold tabular-nums text-foreground">
            {liquid ?? "—"}
          </span>
        </div>
        <div className="flex min-w-[160px] flex-col justify-between p-4">
          <span className="text-body-sm font-medium text-muted">Managing director</span>
          {data?.managingDirector ? (
            <Link
              href={`/character/${data.managingDirector.sequentialId ?? data.managingDirector.characterId}`}
              className="mt-1 inline-flex items-center gap-2 text-body font-semibold text-foreground transition-colors hover:text-primary"
            >
              <Avatar name={data.managingDirector.name} size="h-6 w-6" />
              <span className="truncate">{data.managingDirector.name}</span>
            </Link>
          ) : (
            <span className="text-body text-muted">{data?.imfCorp ? "Vacant" : "—"}</span>
          )}
        </div>
        <div className="flex min-w-[180px] flex-1 flex-col justify-between p-4">
          <span className="text-body-sm font-medium text-muted">Board members</span>
          {board.length === 0 ? (
            <span className="text-body italic text-muted">None seeded</span>
          ) : (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {board.map((b) => (
                <Link
                  key={b.characterId}
                  href={`/character/${b.sequentialId ?? b.characterId}`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-card-border bg-card-elevated px-2.5 py-0.5 text-body-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
                >
                  <Avatar name={b.name} size="h-4 w-4" />
                  <span>{b.name}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="flex min-w-[120px] flex-col justify-between p-4">
          <span className="text-body-sm font-medium text-muted">Active bailouts</span>
          <span className="font-mono text-heading font-bold tabular-nums text-foreground">
            {data?.activeSovereignBailouts.length ?? 0}
          </span>
        </div>
        <div className="flex min-w-[120px] flex-col justify-between p-4">
          <span className="text-body-sm font-medium text-muted">Open board decisions</span>
          <span className="font-mono text-heading font-bold tabular-nums text-foreground">
            {data?.pendingBoardOverrides.length ?? 0}
          </span>
        </div>
        <div className="flex min-w-[160px] flex-col justify-between p-4">
          <span className="text-body-sm font-medium text-muted">Lifetime received</span>
          <span className="font-mono text-heading font-bold tabular-nums text-foreground">
            {data?.totalReceivedAnchor ? formatCapital(data.totalReceivedAnchor, "USD") : "—"}
          </span>
        </div>
      </HeroStatsStrip>
    </header>
  );
}
