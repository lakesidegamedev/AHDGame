"use client";

import FederationFinances from "./components/FederationFinances";
import type { LegacyServiceSnapshot } from "@/lib/world/succession/legacyServiceSnapshot";
import Link from "next/link";
import { GLOBE_BORDER_PALETTE } from "./politicalMapColors";
import dynamic from "next/dynamic";

// The globe is the heaviest client surface on this page: d3-geo, topojson,
// polygon-clipping, four geometry fetches and the SVG path build. Deferring its
// chunk lets the nation tables, headings and filters paint first instead of
// waiting on the map's module graph.
const WorldMapSVG = dynamic(() => import("./components/WorldMapSVG"), {
  loading: () => (
    <div className="space-y-3" aria-hidden="true">
      <div className="h-10 w-full animate-pulse rounded-lg bg-muted/40" />
      <div className="aspect-[800/460] w-full animate-pulse rounded-xl bg-muted/30" />
      <div className="h-20 w-full animate-pulse rounded-lg bg-muted/30" />
    </div>
  ),
});
import { NationsTable, PlannedNationsTable, type NationRow } from "./components/NationsTable";
import type { WorldRoadmapCountry } from "@/lib/worldCountryRegistry";
import type { CountryAccessMap } from "./page";
import { WorldMetricFilterProvider } from "./WorldMetricFilterContext";
import type { WorldEntityMapSnapshot } from "@/lib/world/worldEntityMap";
import type { BlocMapData } from "@/lib/world/blocMembership";
import type { GoverningStyleMapData, PostureMapData } from "@/lib/world/worldOverlayModes";

interface WorldClientProps {
  /** Server-resolved availability and labels, one entry per registered nation. */
  rows: NationRow[];
  roadmap: WorldRoadmapCountry[];
  legacyFinances?: LegacyServiceSnapshot[];
  countryAccess: CountryAccessMap;
  /** Gates the Conflicts entry; mirrors the World navbar link. */
  worldEntities: WorldEntityMapSnapshot;
  /** entityId → bloc, for the globe's Blocs mode. */
  blocMapData: BlocMapData;
  /** Country/entity IDs currently involved in an active conflict. */
  activeWarCountryIds?: string[];
  /** countryId → posture score/tier, for the globe's Government Posture mode. */
  postureMapData?: PostureMapData;
  /** countryId → governing style, for the globe's Governing Style mode. */
  governingStyleMapData?: GoverningStyleMapData;
}

/** The other world pages, each a heading, one link and a line on what is there. */
interface WorldLink {
  heading: string;
  title: string;
  description: string;
  href: string;
}

const MAIN_HEADING = "text-heading font-semibold tracking-tight text-foreground";
const ASIDE_HEADING = "text-body-lg font-semibold text-foreground";

export default function WorldClient({
  rows: allRows,
  roadmap,
  countryAccess,
  worldEntities,
  blocMapData,
  postureMapData,
  governingStyleMapData,
  legacyFinances = [],
  activeWarCountryIds = [],
}: WorldClientProps) {
  // Nations you can play, then nations you can only browse, then nations that
  // are not in the game yet.
  const playableRows = allRows.filter((row) => row.availability.accessMode === "full");
  const econOnlyRows = allRows
    .filter((row) => row.availability.accessMode === "econ-only" && !row.backgroundCountry)
    .sort((a, b) => a.availability.sortOrder - b.availability.sortOrder);
  const hiddenRows = allRows.filter((row) => row.availability.accessMode === "hidden");
  const openRows = [...playableRows, ...econOnlyRows];

  const links: WorldLink[] = [
    {
      heading: "Statecraft",
      title: "Diplomacy & War",
      description:
        "Unified desk for active wars, sanctions, bilateral standing, org ballots, and impact previews.",
      href: "/world/diplomacy",
    },
    {
      heading: "World events",
      title: "Global crises",
      description: "Active world events affecting nations, economies, and metrics.",
      href: "/world/crises",
    },
    {
      heading: "World affairs",
      title: "Conflicts",
      description: "Rivalries, blocs, and confrontations between nations.",
      href: "/world/crises?view=conflicts",
    },
    {
      heading: "World trade",
      title: "Balance of trade",
      description: "Surplus and deficit between nations by country, commodity, and pair.",
      href: "/world/trade",
    },
    {
      heading: "Nations ranked",
      title: "Every nation, ranked",
      description:
        "Order every nation by any national statistic, and compare any of them across a whole category.",
      href: "/world/rankings",
    },
    {
      heading: "Hall of fame",
      title: "Every player, ranked",
      description:
        "Legacy score across every life you have played, for the current iteration or all time.",
      href: "/world/legacy",
    },
  ];

  return (
    <WorldMetricFilterProvider>
      <div className="min-h-screen bg-background pb-36 sm:pb-24">
        <div className="mx-auto max-w-7xl space-y-8 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="max-w-2xl">
              <h1 className="text-display font-bold tracking-tight text-foreground sm:leading-tight">
                World
              </h1>
              <p className="mt-1.5 text-body-lg text-muted">
                Every nation in the game, with world events, trade, and the all-time rankings.
              </p>
            </div>
            <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border shadow-card sm:w-auto">
              <div className="bg-card px-4 py-2.5">
                <div className="text-body-sm font-medium text-muted">Playable</div>
                <div className="font-mono text-body-lg font-bold tabular-nums text-success">
                  {playableRows.length}
                </div>
              </div>
              <div className="bg-card px-4 py-2.5">
                <div className="text-body-sm font-medium text-muted">Econ-only</div>
                <div className="font-mono text-body-lg font-bold tabular-nums text-foreground">
                  {econOnlyRows.length}
                </div>
              </div>
              <div className="bg-card px-4 py-2.5">
                <div className="text-body-sm font-medium text-muted">Planned</div>
                <div className="font-mono text-body-lg font-bold tabular-nums text-muted">
                  {hiddenRows.length + roadmap.length}
                </div>
              </div>
            </div>
          </header>

          {/* Map */}
          <section
            className="space-y-4 rounded-2xl border border-card-border bg-card p-4 shadow-card sm:p-5"
            aria-label="World map"
          >
            <WorldMapSVG
              countryAccess={countryAccess}
              worldEntities={worldEntities}
              blocMapData={blocMapData}
              activeWarCountryIds={activeWarCountryIds}
              postureMapData={postureMapData}
              governingStyleMapData={governingStyleMapData}
            />
            <div className="flex flex-wrap justify-center gap-x-6 gap-y-2 border-t border-card-border/60 pt-3 text-body-sm text-muted">
              <div className="flex items-center gap-2">
                <span
                  className="h-3.5 w-5 rounded-sm border-2 bg-card-elevated"
                  style={{ borderColor: GLOBE_BORDER_PALETTE.playerPeace }}
                />
                <span>Player country</span>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="h-3.5 w-5 rounded-sm border-2 border-dashed bg-card-elevated"
                  style={{ borderColor: GLOBE_BORDER_PALETTE.playerWar }}
                />
                <span>Player at war</span>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="h-3.5 w-5 rounded-sm border-2 border-dashed bg-card-elevated"
                  style={{ borderColor: GLOBE_BORDER_PALETTE.aiWar }}
                />
                <span>Non-player at war</span>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="h-3.5 w-5 rounded-sm border"
                  style={{
                    backgroundColor: "#6698db",
                    borderColor: GLOBE_BORDER_PALETTE.normal,
                  }}
                />
                <span>Every country colored (including background)</span>
              </div>
            </div>
            <p className="text-center text-body-sm text-muted">
              Click any playable, economy, or background nation to open its page. Use the filter
              button on the map for Blocs, Posture, Government, Wars, Sanctions, Party,
              Corporations, or Metric views.
            </p>
          </section>

          <FederationFinances snapshots={legacyFinances} />

          <div className="grid gap-6 xl:grid-cols-3">
            <div className="min-w-0 space-y-6 xl:col-span-2">
              {openRows.length > 0 && (
                <section className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
                  <div className="border-b border-card-border bg-card-muted px-5 py-3.5">
                    <h2 className={MAIN_HEADING}>Nations</h2>
                    <p className="mt-1 max-w-2xl text-body-sm text-muted">
                      {openRows.length} nations are open. Econ-only nations are open to browse, not
                      to play: inspect their politics, legislature, and economy before investing.
                    </p>
                  </div>
                  <div className="px-5 py-4">
                    <NationsTable rows={openRows} />
                  </div>
                </section>
              )}

              {(hiddenRows.length > 0 || roadmap.length > 0) && (
                <section className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
                  <div className="border-b border-card-border bg-card-muted px-5 py-3.5">
                    <h2 className={MAIN_HEADING}>Planned nations</h2>
                    <p className="mt-1 max-w-2xl text-body-sm text-muted">
                      Not open yet. Each is in development or planned, with its own electoral system
                      and regional politics.
                    </p>
                  </div>
                  <div className="px-5 py-4">
                    <PlannedNationsTable hidden={hiddenRows} roadmap={roadmap} />
                  </div>
                </section>
              )}
            </div>

            <aside className="min-w-0 space-y-3" aria-label="More of the world">
              <div className="text-body-sm font-semibold uppercase tracking-wider text-muted">
                Explore the world
              </div>
              {links.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="group block rounded-xl border border-card-border bg-card p-4 shadow-card transition-colors hover:border-primary/40 hover:bg-card-elevated/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-body-sm font-medium text-muted">{link.heading}</span>
                      <h2 className={`${ASIDE_HEADING} group-hover:text-primary`}>{link.title}</h2>
                    </div>
                    <span
                      aria-hidden
                      className="shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                    >
                      →
                    </span>
                  </div>
                  <p className="mt-1 text-body-sm text-muted">{link.description}</p>
                </Link>
              ))}
            </aside>
          </div>
        </div>
      </div>
    </WorldMetricFilterProvider>
  );
}
