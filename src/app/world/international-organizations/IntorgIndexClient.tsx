"use client";

import { EuropeanTreatiesPanel } from "./components/EuropeanTreatiesPanel";
import { useMemo, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { CountryFlag } from "@/components/CountryFlag";
import { Skeleton } from "@/components/ui/Skeleton";
import { useWorldView } from "./useWorldView";
import { homeCountryOf } from "./orgTypes";
import { orgHref } from "./orgRouting";
import { OrgDirectory } from "./components/OrgDirectory";
import { YourDelegations } from "./components/YourDelegations";
import { GlobalResolutionsFeed } from "./components/GlobalResolutionsFeed";
import { UsRepresentationNotice } from "./components/UsRepresentationNotice";

// The map loads d3/topojson and every region shard, and the create form carries
// the org catalogue. Both sit around the directory, so defer them rather than
// holding the page on ~150 KB of graphics and registry code.
const OrgWorldMap = dynamic(
  () => import("./components/OrgWorldMap").then((m) => ({ default: m.OrgWorldMap })),
  { ssr: false, loading: () => <Skeleton className="h-[420px] w-full rounded-2xl" /> }
);
const CreateOrgForm = dynamic(
  () => import("./components/CreateOrgForm").then((m) => ({ default: m.CreateOrgForm })),
  { ssr: false, loading: () => <Skeleton className="h-28 w-full rounded-xl" /> }
);

/**
 * International Organizations index: the page header, your delegations, a create
 * flow, the cross-org resolutions feed, and the org directory. Each org links to
 * its own page. (The world map mounts here in Phase 2.)
 */
export default function IntorgIndexClient() {
  const router = useRouter();
  const { data, viewer, loading } = useWorldView();
  const [view, setView] = useState<"all" | "delegations" | "directory" | "resolutions">("all");
  const orgs = useMemo(() => data?.organizations ?? [], [data?.organizations]);
  const actingOrHomeCountry = viewer?.foreignMinisterOf ?? viewer?.headOfGovernmentOf ?? null;

  const stats = useMemo(() => {
    const focusCountry = homeCountryOf(viewer);
    const openVotes = orgs.reduce(
      (sum, o) =>
        sum +
        o.pendingLegislation.length +
        o.pendingMembershipProposals.length +
        o.pendingLeadershipElections.length,
      0
    );
    const inForce = orgs.reduce((sum, o) => sum + o.activeLegislation.length, 0);
    const delegations = focusCountry
      ? orgs.filter(
          (o) =>
            o.members.some((m) => m.countryId === focusCountry) ||
            o.pendingMembershipProposals.some((p) => p.proposingCountryId === focusCountry)
        ).length
      : 0;
    return {
      total: orgs.length,
      openVotes,
      inForce,
      delegations,
      resolutions: openVotes + inForce,
    };
  }, [orgs, viewer]);

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Page header */}
        <header className="rounded-2xl border border-card-border bg-card p-5 shadow-card sm:p-6">
          <Link
            href="/world"
            className="inline-flex items-center gap-1.5 text-body-sm font-medium text-muted hover:text-foreground"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 19l-7-7 7-7"
              />
            </svg>
            World
          </Link>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-body-sm font-medium text-muted">Diplomacy</p>
              <h1 className="text-display font-bold text-foreground sm:text-display">
                International organizations
              </h1>
              <p className="mt-1 max-w-2xl text-body text-muted">
                Multilateral institutions, free-trade agreements, and elected leadership. Foreign
                ministers may apply to join, propose legislation, and vote on behalf of their
                country.
              </p>
            </div>
            {viewer &&
              (viewer.foreignMinisterCountryName || viewer.headOfGovernmentCountryName) && (
                <div className="rounded-lg border border-secondary/30 bg-secondary/10 px-3 py-2 text-body-sm">
                  <p className="font-semibold uppercase tracking-widest text-secondary">
                    Diplomatic role
                  </p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-foreground">
                    {actingOrHomeCountry && <CountryFlag country={actingOrHomeCountry} size="sm" />}
                    <span>
                      {viewer.foreignMinisterCountryName
                        ? `Foreign Minister of ${viewer.foreignMinisterCountryName}`
                        : `Head of Government of ${viewer.headOfGovernmentCountryName}`}
                    </span>
                  </p>
                </div>
              )}
          </div>
        </header>
        <UsRepresentationNotice status={viewer?.usRepresentation} />

        {loading ? (
          <div className="space-y-4">
            <Skeleton className="h-40 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        ) : !data ? (
          <div className="rounded-xl border border-card-border bg-card p-8 text-center text-body text-muted">
            Could not load organizations. Try refreshing.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border sm:grid-cols-4">
              {[
                { label: "Organizations", value: stats.total },
                { label: "Open votes", value: stats.openVotes },
                { label: "Resolutions in force", value: stats.inForce },
                { label: "Your delegations", value: stats.delegations },
              ].map((tile) => (
                <div key={tile.label} className="bg-card px-4 py-3">
                  <div className="text-body-sm text-muted">{tile.label}</div>
                  <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                    {tile.value}
                  </div>
                </div>
              ))}
            </div>

            <div
              role="tablist"
              aria-label="Organization views"
              className="flex gap-5 overflow-x-auto border-b border-card-border"
            >
              {(
                [
                  { id: "all", label: "All", count: stats.total },
                  { id: "delegations", label: "Your delegations", count: stats.delegations },
                  { id: "directory", label: "Directory", count: stats.total },
                  { id: "resolutions", label: "Resolutions", count: stats.resolutions },
                ] as const
              ).map((tab) => {
                const active = view === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setView(tab.id)}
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

            {view === "all" && (
              <>
                <OrgWorldMap orgs={orgs} />
                {data.europeanLadder && (
                  <EuropeanTreatiesPanel
                    ladder={data.europeanLadder}
                    currentTurn={data.currentTurn}
                  />
                )}
                <CreateOrgForm viewer={viewer} onCreated={(id) => router.push(orgHref({ id }))} />
              </>
            )}
            {(view === "all" || view === "delegations") && (
              <YourDelegations orgs={orgs} viewer={viewer} />
            )}
            {(view === "all" || view === "directory") && (
              <OrgDirectory orgs={orgs} viewer={viewer} />
            )}
            {(view === "all" || view === "resolutions") && (
              <GlobalResolutionsFeed orgs={orgs} currentTurn={data.currentTurn} />
            )}
          </>
        )}
      </div>
    </div>
  );
}
