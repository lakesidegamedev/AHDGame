"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { partyApiUrl } from "@/lib/urls";
import type { CaucusHealthItem } from "@/lib/caucus/caucusHealth";
import type {
  PartyAnalyticsCaucusRiskItem,
  PartyAnalyticsLink,
  PartyAnalyticsPayload,
  PartyAnalyticsRiskItem,
  PartyAnalyticsSlateCoverageItem,
  PartyAnalyticsSlateItem,
  PartyAnalyticsStateMetric,
} from "@/lib/partyAnalytics/types";
import { apiErrorText } from "@/lib/errors/catalog";

function getRiskBadgeColor(
  riskLabel: PartyAnalyticsRiskItem["riskLabel"] | PartyAnalyticsCaucusRiskItem["exitRiskLabel"]
) {
  switch (riskLabel) {
    case "Critical":
      return "error";
    case "Elevated":
      return "warning";
    default:
      return "secondary";
  }
}

function SectionHeader({
  title,
  description,
  link,
}: {
  title: string;
  description: string;
  link?: PartyAnalyticsLink;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <h2 className="text-heading font-semibold text-foreground">{title}</h2>
        <p className="mt-1 max-w-3xl text-body leading-relaxed text-muted">{description}</p>
      </div>
      {link ? (
        <Link
          href={link.href}
          className="inline-flex h-9 items-center justify-center rounded-lg border border-card-border bg-card px-3.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated hover:border-muted/40"
        >
          {link.label}
        </Link>
      ) : null}
    </div>
  );
}

function SummaryMetric({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string | number;
  tone?: "default" | "success" | "warning" | "error" | "secondary";
}) {
  const toneClass =
    tone === "success"
      ? "text-success"
      : tone === "warning"
        ? "text-warning"
        : tone === "error"
          ? "text-error"
          : tone === "secondary"
            ? "text-secondary"
            : "text-foreground";
  return (
    <div className="rounded-xl border border-card-border bg-card p-4">
      <p className="text-body-sm text-muted">{label}</p>
      <p className={`mt-2 text-heading font-bold tabular-nums ${toneClass}`}>{value}</p>
    </div>
  );
}

function MetricList({
  title,
  items,
  render,
  empty,
}: {
  title: string;
  items: readonly unknown[];
  render: (item: unknown) => React.ReactNode;
  empty: string;
}) {
  return (
    <div className="rounded-xl border border-card-border bg-card p-4">
      <h3 className="text-body-lg font-semibold text-foreground">{title}</h3>
      <div className="mt-4 space-y-3">
        {items.length === 0 ? (
          <p className="text-body text-muted">{empty}</p>
        ) : (
          items.map((item, index) => <div key={index}>{render(item)}</div>)
        )}
      </div>
    </div>
  );
}

function StateMetricRow({ item }: { item: PartyAnalyticsStateMetric }) {
  const growthTone =
    item.growthPerTurn > 0
      ? "text-success"
      : item.growthPerTurn < 0
        ? "text-warning"
        : "text-muted";
  const growthLabel =
    item.growthPerTurn > 0
      ? `Growth +${item.growthPerTurn.toFixed(1)}/turn`
      : item.growthPerTurn < 0
        ? `Growth ${item.growthPerTurn.toFixed(1)}/turn`
        : "Growth 0.0/turn";
  return (
    <Link
      href={item.href}
      className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted/50 px-3 py-2 transition-colors hover:border-primary/40 hover:bg-card-muted"
    >
      <div className="min-w-0">
        <p className="truncate text-body font-medium text-foreground">{item.stateName}</p>
        <p className="text-body-sm text-muted">{item.organization.toFixed(1)} org</p>
      </div>
      <div className="text-right">
        <p className={`text-body-sm ${growthTone}`}>{growthLabel}</p>
      </div>
    </Link>
  );
}

function RiskRow({ item }: { item: PartyAnalyticsRiskItem }) {
  return (
    <Link
      href={item.href}
      className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted/50 px-3 py-2 transition-colors hover:border-primary/40 hover:bg-card-muted"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <p className="truncate text-body font-medium text-foreground">{item.name}</p>
          <Badge color={getRiskBadgeColor(item.riskLabel)}>{item.riskLabel}</Badge>
        </div>
        <p className="text-body-sm text-muted">
          {displayCanadianRegionCode(item.homeState)}
          {/* Every row names an office, so a short row is not read as missing data. */}
          {` · ${item.currentOffice || "No office"}`}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Badge color="warning">LOY {item.loyalty.toFixed(1)}</Badge>
        <Badge color="secondary">AMB {item.ambition.toFixed(1)}</Badge>
        <Badge color="error">STUB {item.stubbornness.toFixed(1)}</Badge>
      </div>
    </Link>
  );
}

function CaucusRiskRow({ item }: { item: PartyAnalyticsCaucusRiskItem }) {
  return (
    <Link
      href={item.href}
      className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted/50 px-3 py-2 transition-colors hover:border-primary/40 hover:bg-card-muted"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <p className="truncate text-body font-medium text-foreground">{item.nppName}</p>
          <Badge color={getRiskBadgeColor(item.exitRiskLabel)}>{item.exitRiskLabel}</Badge>
        </div>
        <p className="text-body-sm text-muted">
          {item.caucusName}
          {item.chairName ? ` · Chair ${item.chairName}` : ""}
        </p>
      </div>
      <div className="text-right">
        <p className="text-body font-semibold text-warning tabular-nums">
          Rel {item.relationshipWithChair.toFixed(1)}
        </p>
        <p className="text-body-sm text-muted">Exit in {item.gapFromExit.toFixed(1)}</p>
      </div>
    </Link>
  );
}

function SlateItemRow({ item }: { item: PartyAnalyticsSlateItem }) {
  return (
    <Link
      href={item.href}
      className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted/50 px-3 py-2 transition-colors hover:border-primary/40 hover:bg-card-muted"
    >
      <div className="min-w-0">
        <p className="truncate text-body font-medium text-foreground">{item.electionLabel}</p>
        <p className="text-body-sm text-muted">{displayCanadianRegionCode(item.state)}</p>
      </div>
      <Badge color={item.statusLabel.startsWith("No") ? "warning" : "error"}>
        {item.statusLabel}
      </Badge>
    </Link>
  );
}

function SlateCoverageRow({ item }: { item: PartyAnalyticsSlateCoverageItem }) {
  const uncovered = item.totalRaces - item.coveredRaces;
  return (
    <Link
      href={item.href}
      className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted/50 px-3 py-2 transition-colors hover:border-primary/40 hover:bg-card-muted"
    >
      <div>
        <p className="text-body font-medium text-foreground">
          {displayCanadianRegionCode(item.state)}
        </p>
        <p className="text-body-sm text-muted">
          {item.coveredRaces}/{item.totalRaces} covered · {item.filedRaces} filed
        </p>
      </div>
      <Badge color={uncovered > 0 ? "warning" : "success"}>
        {uncovered > 0 ? `${uncovered} open` : "Covered"}
      </Badge>
    </Link>
  );
}

function getCaucusStatusBadgeColor(statusLabel: CaucusHealthItem["statusLabel"]) {
  switch (statusLabel) {
    case "Fragile":
      return "error";
    case "Strained":
      return "warning";
    default:
      return "success";
  }
}

function formatChurnCount(item: CaucusHealthItem, recentWindowTurns: number) {
  const parts = [
    item.recentJoinCount > 0 ? `+${item.recentJoinCount}` : null,
    item.recentLeaveCount > 0 ? `-${item.recentLeaveCount}` : null,
    item.recentForcedExitCount > 0 ? `${item.recentForcedExitCount} forced` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0
    ? `${parts.join(" · ")} in ${recentWindowTurns}t`
    : `Quiet ${recentWindowTurns}t`;
}

function CaucusHealthRow({
  item,
  recentWindowTurns,
}: {
  item: CaucusHealthItem;
  recentWindowTurns: number;
}) {
  return (
    <Link
      href={item.href}
      className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted/50 px-3 py-2 transition-colors hover:border-primary/40 hover:bg-card-muted"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <p className="truncate text-body font-medium text-foreground">{item.caucusName}</p>
          <Badge color={getCaucusStatusBadgeColor(item.statusLabel)}>{item.statusLabel}</Badge>
        </div>
        <p className="truncate text-body-sm text-muted">{item.statusReason}</p>
      </div>
      <div className="text-right">
        <p className="text-body font-semibold text-foreground tabular-nums">
          {item.memberCounts.total} members
        </p>
        <p className="text-body-sm text-muted">{formatChurnCount(item, recentWindowTurns)}</p>
      </div>
    </Link>
  );
}

export function PartyAnalyticsTab({
  countryCode,
  partyId,
  initialData = null,
}: {
  countryCode: string;
  partyId: string;
  initialData?: PartyAnalyticsPayload | null;
}) {
  const [data, setData] = useState<PartyAnalyticsPayload | null>(initialData);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(`${partyApiUrl(countryCode, partyId)}/analytics`);
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(apiErrorText(body, "Failed to load analytics"));
        }
        const body = (await response.json()) as PartyAnalyticsPayload;
        if (!cancelled) setData(body);
      } catch (fetchError) {
        if (!cancelled)
          setError(fetchError instanceof Error ? fetchError.message : "Failed to load analytics");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [countryCode, partyId, initialData]);

  if (loading) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-6">
        <p className="text-body text-muted animate-pulse">Loading analytics...</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-error/30 bg-error/10 p-6">
        <p className="text-body font-medium text-error">Analytics unavailable</p>
        <p className="mt-2 text-body text-muted">{error ?? "No analytics payload returned."}</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="rounded-xl border border-card-border bg-card p-6">
        <SectionHeader
          title="Party command center"
          description="Track where the party is growing, which NPPs look unstable, and where Slate coverage is breaking down. Every card links directly to the place leadership can go act on it."
        />
      </div>

      <section className="space-y-4">
        <SectionHeader
          title="Expansion watch"
          description="These cards surface where the party is strongest, where it still has the most room to build, and how quickly state organization is growing or shrinking each turn. Click any state row to jump straight into that state party page."
          link={data.links.stateParties}
        />
        <div className="grid gap-4 md:grid-cols-3">
          <SummaryMetric label="Tracked state parties" value={data.org.totalStateOrgs} />
          <SummaryMetric
            label="Growing states"
            value={data.org.positiveGrowthCount}
            tone="success"
          />
          <SummaryMetric
            label="Shrinking states"
            value={data.org.negativeGrowthCount}
            tone="warning"
          />
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <MetricList
            title="Growth leaders"
            items={data.org.growthLeaders}
            render={(item) => <StateMetricRow item={item as PartyAnalyticsStateMetric} />}
            empty="No state organization data on file."
          />
          <div className="rounded-xl border border-card-border bg-card p-4">
            <h3 className="text-body-lg font-semibold text-foreground">Growth watch</h3>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div>
                <p className="text-body-sm font-medium text-success">Growing</p>
                <div className="mt-3 space-y-3">
                  {data.org.positiveGrowth.length === 0 ? (
                    <p className="text-body text-muted">No states are growing right now.</p>
                  ) : (
                    data.org.positiveGrowth.map((item) => (
                      <StateMetricRow key={`rise-${item.stateId}`} item={item} />
                    ))
                  )}
                </div>
              </div>
              <div>
                <p className="text-body-sm font-medium text-warning">Shrinking</p>
                <div className="mt-3 space-y-3">
                  {data.org.negativeGrowth.length === 0 ? (
                    <p className="text-body text-muted">No states are shrinking right now.</p>
                  ) : (
                    data.org.negativeGrowth.map((item) => (
                      <StateMetricRow key={`slide-${item.stateId}`} item={item} />
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <SectionHeader
          title="Whip risk"
          description="These summaries surface the NPPs most likely to ignore party direction, plus active whip defiance and caucus members drifting close to their chair-relationship exit threshold. Click any row to jump directly to that NPP profile."
          link={data.links.whipRoom}
        />
        <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-7">
          <SummaryMetric
            label="Low loyalty"
            value={data.discipline.lowLoyaltyCount}
            tone="warning"
          />
          <SummaryMetric
            label="Likely whip breakers"
            value={data.discipline.likelyWhipBreakers}
            tone="error"
          />
          <SummaryMetric
            label="Caution pool"
            value={data.discipline.cautionCount}
            tone="secondary"
          />
          <SummaryMetric
            label="Active defiance"
            value={data.discipline.activeDefianceCount}
            tone="error"
          />
          <SummaryMetric
            label="Caucus risk"
            value={data.discipline.caucusRiskCount}
            tone="warning"
          />
          <SummaryMetric
            label="Critical risk"
            value={data.discipline.criticalRiskCount}
            tone="error"
          />
          <SummaryMetric
            label="Elevated risk"
            value={data.discipline.elevatedRiskCount}
            tone="secondary"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {[data.links.whipRoom, data.links.caucuses, data.links.npps].map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="inline-flex h-8 items-center justify-center rounded-md border border-card-border bg-card px-3 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated hover:border-muted/40"
            >
              {link.label}
            </Link>
          ))}
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <SummaryMetric
            label="Players defying"
            value={data.discipline.playerDefianceCount}
            tone="warning"
          />
          <SummaryMetric
            label="NPPs defying"
            value={data.discipline.nppDefianceCount}
            tone="error"
          />
          <SummaryMetric
            label="Whip room watch"
            value={data.discipline.activeDefianceCount > 0 ? "Attention" : "Clear"}
            tone={data.discipline.activeDefianceCount > 0 ? "warning" : "success"}
          />
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <MetricList
            title="Discipline watch"
            items={data.discipline.disciplineWatch}
            render={(item) => <RiskRow item={item as PartyAnalyticsRiskItem} />}
            empty="No low-loyalty NPPs on watch."
          />
          <MetricList
            title="High stubbornness"
            items={data.discipline.highStubbornness}
            render={(item) => <RiskRow item={item as PartyAnalyticsRiskItem} />}
            empty="No stubbornness spikes on file."
          />
          <MetricList
            title="Caucus exit risk"
            items={data.discipline.caucusRisk}
            render={(item) => <CaucusRiskRow item={item as PartyAnalyticsCaucusRiskItem} />}
            empty="No caucus NPPs are close to the exit threshold."
          />
        </div>
      </section>

      <section className="space-y-4">
        <SectionHeader
          title="Bloc stability"
          description="These cards show which caucuses are stable, where member churn or whip defiance is building, and which blocs have NPPs drifting close to their chair-relationship exit floor."
          link={data.links.caucuses}
        />
        <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
          <SummaryMetric label="Healthy" value={data.caucuses.healthyCount} tone="success" />
          <SummaryMetric label="Strained" value={data.caucuses.strainedCount} tone="warning" />
          <SummaryMetric label="Fragile" value={data.caucuses.fragileCount} tone="error" />
          <SummaryMetric
            label="Chair elections"
            value={data.caucuses.activeElectionCount}
            tone="secondary"
          />
          <SummaryMetric
            label="Recent forced exits"
            value={data.caucuses.recentForcedExitCount}
            tone="error"
          />
          <SummaryMetric
            label="Active caucus defiance"
            value={data.caucuses.activeDefianceCount}
            tone="warning"
          />
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <MetricList
            title="Fragile or strained caucuses"
            items={data.caucuses.caucuses.filter((item) => item.statusLabel !== "Healthy")}
            render={(item) => (
              <CaucusHealthRow
                item={item as CaucusHealthItem}
                recentWindowTurns={data.caucuses.recentWindowTurns}
              />
            )}
            empty="All caucuses are currently healthy."
          />
          <MetricList
            title="All caucuses"
            items={data.caucuses.caucuses}
            render={(item) => (
              <CaucusHealthRow
                item={item as CaucusHealthItem}
                recentWindowTurns={data.caucuses.recentWindowTurns}
              />
            )}
            empty="No caucuses founded yet."
          />
        </div>
      </section>

      <section className="space-y-4">
        <SectionHeader
          title="Election bench management"
          description="This section summarizes whether the party is covering its live races, where slates are still unresolved, and where assignments already look shaky. Analytics drill-ins open the Slate tab already focused on the relevant state."
          link={data.links.slate}
        />
        <div className="grid gap-4 md:grid-cols-4 xl:grid-cols-7">
          <SummaryMetric label="Active races" value={data.slate.activeRaceCount} />
          <SummaryMetric label="No coverage" value={data.slate.uncoveredRaceCount} tone="warning" />
          <SummaryMetric
            label="Awaiting resolution"
            value={data.slate.awaitingResolutionCount}
            tone="secondary"
          />
          <SummaryMetric label="Filed" value={data.slate.filedCount} tone="success" />
          <SummaryMetric
            label="Likely declines"
            value={data.slate.likelyDeclineCount}
            tone="error"
          />
          <SummaryMetric
            label="States needing coverage"
            value={data.slate.statesNeedingCoverageCount}
            tone="warning"
          />
          <SummaryMetric
            label="States with declines"
            value={data.slate.statesWithLikelyDeclinesCount}
            tone="error"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {[data.links.slate, data.links.elections].map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="inline-flex h-8 items-center justify-center rounded-md border border-card-border bg-card px-3 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated hover:border-muted/40"
            >
              {link.label}
            </Link>
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-3">
          <MetricList
            title="Open races without coverage"
            items={data.slate.noCoverage}
            render={(item) => <SlateItemRow item={item as PartyAnalyticsSlateItem} />}
            empty="Every live race has Slate coverage."
          />
          <MetricList
            title="At-risk assignments"
            items={data.slate.atRiskAssignments}
            render={(item) => <SlateItemRow item={item as PartyAnalyticsSlateItem} />}
            empty="No current assignments are flashing decline risk."
          />
          <MetricList
            title="State coverage heat list"
            items={data.slate.stateCoverage}
            render={(item) => <SlateCoverageRow item={item as PartyAnalyticsSlateCoverageItem} />}
            empty="No live state coverage data."
          />
        </div>
      </section>
    </div>
  );
}
