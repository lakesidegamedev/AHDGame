"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { fetchJson } from "@/lib/observability/fetchJson";
import { Skeleton } from "@/components/ui/Skeleton";
import type { CrisisBoard, BoardCrisis } from "@/lib/crises/queries/crisisBoard";
import { SovereignDebtWatchPanel } from "@/components/world/SovereignDebtWatchPanel";
import LongTermCrisesStrip from "@/components/world/LongTermCrisesStrip";
import type { Conflict } from "@/app/world/conflicts/_coldwar/conflicts";
import { CrisisBoardMap } from "./CrisisBoardMap";
import { BoardCard, ExposurePanel, RegionalGroupCard } from "./CrisisBoardCards";
import { HIGH_SEVERITY_SCORE, SECTION_META, SECTION_ORDER } from "@/lib/crises/rules/crisisRow";
import { SEVERITY_BADGE, formatDeadline } from "./crisisBoardStyle";

type View = "all" | "mine" | "conflicts" | "global" | "country" | "region" | "debt";

const VIEWS: Array<{ id: View; label: string }> = [
  { id: "all", label: "All" },
  { id: "mine", label: "Affecting me" },
  { id: "conflicts", label: "Conflicts" },
  { id: "global", label: "Global" },
  { id: "country", label: "National" },
  { id: "region", label: "Regional" },
  { id: "debt", label: "Debt watch" },
];

const CONFLICT_SEVERITY_BADGE: Record<Conflict["sev"], string> = {
  CRITICAL: SEVERITY_BADGE.high,
  MAJOR: SEVERITY_BADGE.high,
  ACTIVE: SEVERITY_BADGE.medium,
  "WINDING DOWN": SEVERITY_BADGE.low,
};

function matchesView(c: BoardCrisis, view: View): boolean {
  switch (view) {
    case "mine":
      return c.exposure.length > 0;
    case "conflicts":
      return c.kind === "war";
    case "global":
    case "country":
    case "region":
      return c.scope === view;
    default:
      return true;
  }
}

function WarRow({ conflict }: { conflict: Conflict }) {
  return (
    <Link
      href={`/world/conflicts/${conflict.conflictId}`}
      className="flex items-center gap-2 rounded-xl border border-card-border bg-card p-3.5 text-body shadow-card transition-colors hover:border-foreground/30 hover:bg-card-elevated/30"
    >
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-foreground">{conflict.name}</span>
        <span className="block text-body-sm text-muted">
          {conflict.region} · {conflict.west} vs {conflict.east} · {conflict.deaths}
        </span>
      </span>
      {conflict.escalating && (
        <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-body-sm font-medium text-warning">
          Escalating
        </span>
      )}
      <span
        className={`shrink-0 rounded-full border px-2 py-0.5 text-body-sm ${CONFLICT_SEVERITY_BADGE[conflict.sev]}`}
      >
        {conflict.sev === "WINDING DOWN" ? "Winding down" : conflict.sev.toLowerCase()}
      </span>
    </Link>
  );
}

function CrisisBoardPage() {
  const router = useRouter();
  const params = useSearchParams();
  const requested = params.get("view") as View | null;
  const view: View = VIEWS.some((v) => v.id === requested) ? (requested as View) : "all";

  const [board, setBoard] = useState<CrisisBoard | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/crises/board", { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      setBoard((await r.json()) as CrisisBoard);
      setError(null);
    } catch {
      setError("Could not load crisis data. Please try again.");
    }
  }, []);

  useEffect(() => {
    load();
    fetchJson<{ user?: { isAdmin?: boolean } }>("/api/auth/me", { feature: "world-crises-auth" })
      .then((d) => setIsAdmin(!!d.user?.isAdmin))
      .catch(() => {});
    fetchJson<{ conflicts?: Conflict[] }>("/api/world/conflicts/feed", {
      feature: "world-crises-conflicts",
    })
      .then((d) => setConflicts(d.conflicts ?? []))
      .catch(() => {});
  }, [load]);

  const setView = (next: View) =>
    router.replace(next === "all" ? "/world/crises" : `/world/crises?view=${next}`);

  const visible = useMemo(
    () => (board?.crises ?? []).filter((c) => matchesView(c, view)),
    [board, view]
  );
  const active = visible.filter((c) => c.status === "active" && c.kind !== "opportunity");

  const focus = (id: string) => {
    setSelectedId(id);
    document
      .getElementById(`crisis-${id}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const activeThreats = (board?.crises ?? []).filter(
    (c) => c.status === "active" && c.kind !== "opportunity"
  );
  const globalCount = activeThreats.filter((c) => c.scope === "global").length;
  const nationalCount = activeThreats.filter((c) => c.scope === "country").length;
  const regionalCount = activeThreats.filter((c) => c.scope === "region").length;
  const severeCount = activeThreats.filter((c) => c.severity === "high").length;
  const opportunityCount = (board?.crises ?? []).filter(
    (c) => c.status === "active" && c.kind === "opportunity"
  ).length;
  const mineCount = (board?.crises ?? []).filter((c) => c.exposure.length > 0).length;
  const actionableCrises = (board?.crises ?? [])
    .filter((c) => c.status === "active" && c.viewerCanAct)
    .sort((a, b) => {
      const da = a.decisionDeadline
        ? new Date(a.decisionDeadline).getTime()
        : Number.MAX_SAFE_INTEGER;
      const db = b.decisionDeadline
        ? new Date(b.decisionDeadline).getTime()
        : Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  const nextAction = actionableCrises[0] ?? null;
  const nextActionDeadline = nextAction ? formatDeadline(nextAction.decisionDeadline) : null;
  const showWars = view === "all" || view === "conflicts";

  const viewCounts: Partial<Record<View, number>> = {
    all: activeThreats.length + opportunityCount,
    mine: mineCount,
    conflicts: conflicts.length,
    global: globalCount,
    country: nationalCount,
    region: regionalCount,
  };

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link href="/world" className="text-body-sm text-muted hover:text-foreground">
              ← World
            </Link>
            <h1 className="text-heading font-bold text-foreground">Crises</h1>
            <p className="text-body text-muted">
              {board
                ? `${activeThreats.length} active threats across the world. Open any card or jump straight to items needing your response.`
                : "Loading"}
            </p>
          </div>
          {isAdmin && (
            <Link
              href="/control/world/crises"
              className="rounded-lg border border-card-border bg-card px-3 py-2 text-body text-muted shadow-card hover:text-foreground"
            >
              Manage crises (admin)
            </Link>
          )}
        </header>

        <LongTermCrisesStrip />

        {board && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card">
              <div className="text-body-sm text-muted">Active threats</div>
              <div className="mt-0.5 font-mono text-heading font-bold tabular-nums text-foreground">
                {activeThreats.length}
              </div>
              <div className="text-body-sm text-muted">
                {globalCount} global · {nationalCount} nat · {regionalCount} reg
              </div>
            </div>
            <div className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card">
              <div className="text-body-sm text-muted">Severe ({HIGH_SEVERITY_SCORE}+)</div>
              <div
                className={`mt-0.5 font-mono text-heading font-bold tabular-nums ${
                  severeCount > 0 ? "text-error" : "text-foreground"
                }`}
              >
                {severeCount}
              </div>
              <div className="text-body-sm text-muted">High-impact crises</div>
            </div>
            <div className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card">
              <div className="text-body-sm text-muted">Opportunities</div>
              <div
                className={`mt-0.5 font-mono text-heading font-bold tabular-nums ${
                  opportunityCount > 0 ? "text-success" : "text-foreground"
                }`}
              >
                {opportunityCount}
              </div>
              <div className="text-body-sm text-muted">Bids &amp; openings</div>
            </div>
            <button
              type="button"
              onClick={() => setView(board.actionCount > 0 ? "mine" : "all")}
              className={`rounded-xl border px-4 py-3 text-left shadow-card transition-colors ${
                board.actionCount > 0
                  ? "border-success/40 bg-success/5 hover:border-success"
                  : "border-card-border bg-card"
              }`}
            >
              <div className="text-body-sm text-muted">Need your response</div>
              <div
                className={`mt-0.5 font-mono text-heading font-bold tabular-nums ${
                  board.actionCount > 0 ? "text-success" : "text-foreground"
                }`}
              >
                {board.actionCount}
              </div>
              <div className="text-body-sm text-muted">
                {board.actionCount > 0 ? "Click to filter Affecting me" : "All caught up"}
              </div>
            </button>
          </div>
        )}

        {board && board.actionCount > 0 && nextAction && view !== "debt" && (
          <section
            aria-label="Your response needed"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/5 px-4 py-3 shadow-card"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-success/15 px-2 py-0.5 text-body-sm font-bold uppercase tracking-wide text-success">
                  Action needed
                </span>
                <p className="text-body font-semibold text-foreground">
                  {board.actionCount === 1
                    ? `${nextAction.name} awaits your response`
                    : `${board.actionCount} crises await your response`}
                </p>
                {nextActionDeadline && (
                  <span className="font-mono text-body-sm font-medium text-warning">
                    Soonest: {nextActionDeadline}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-body-sm text-muted">
                Next up: {nextAction.name}. Filter to Affecting me to review everything tied to your
                offices, holdings, or nation.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {view !== "mine" && (
                <button
                  type="button"
                  onClick={() => setView("mine")}
                  className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
                >
                  Filter mine ({mineCount})
                </button>
              )}
              <Link
                href={nextAction.href}
                className="rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                Respond now
              </Link>
            </div>
          </section>
        )}

        <nav
          aria-label="Crisis views"
          className="flex gap-1 overflow-x-auto border-b border-card-border"
        >
          {VIEWS.map((v) => {
            const count = board ? viewCounts[v.id] : undefined;
            return (
              <button
                key={v.id}
                onClick={() => setView(v.id)}
                aria-current={view === v.id ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors ${
                  view === v.id
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                <span>{v.label}</span>
                {count !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-px font-mono text-body-sm tabular-nums ${
                      v.id === "mine" && board && board.actionCount > 0
                        ? "bg-success/15 text-success"
                        : "bg-card-muted text-muted"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {error ? (
          <div className="rounded-xl border border-card-border bg-card p-8 text-center">
            <p className="mb-3 text-body text-muted">{error}</p>
            <button
              onClick={load}
              className="rounded-lg border border-card-border px-4 py-2 text-body text-foreground"
            >
              Retry
            </button>
          </div>
        ) : view === "debt" ? (
          <SovereignDebtWatchPanel />
        ) : !board ? (
          <Skeleton className="h-80 w-full rounded-xl" />
        ) : (
          <>
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="space-y-3 lg:col-span-2">
                <CrisisBoardMap
                  crises={active}
                  links={board.links}
                  selectedId={selectedId}
                  onSelect={focus}
                />
              </div>
              <ExposurePanel crises={board.crises} authenticated={board.authenticated} />
            </div>

            {SECTION_ORDER.map((section) => {
              const rows = visible.filter((c) => {
                if (section === "aftermath") return c.section === "aftermath";
                return c.section === section && c.kind !== "opportunity";
              });
              if (rows.length === 0) return null;

              if (section === "ongoing") {
                const majorRows = rows.filter((c) => c.scope !== "region");
                const regionalRows = rows.filter((c) => c.scope === "region");
                const groupedRegional = new Map<string, BoardCrisis[]>();
                for (const row of regionalRows) {
                  const key = row.name;
                  groupedRegional.set(key, [...(groupedRegional.get(key) ?? []), row]);
                }
                return (
                  <div key={section} className="space-y-4">
                    {majorRows.length > 0 && (
                      <section className="space-y-2">
                        <div className="flex items-baseline gap-2">
                          <h2 className="text-body-lg font-semibold text-foreground">
                            Global & national crises
                          </h2>
                          <span className="text-body-sm tabular-nums text-muted">
                            {majorRows.length}
                          </span>
                          <span className="hidden text-body-sm text-muted sm:inline">
                            {SECTION_META[section].hint}
                          </span>
                        </div>
                        <div className="grid gap-2">
                          {majorRows.map((c) => (
                            <BoardCard
                              key={c.id}
                              crisis={c}
                              selected={c.id === selectedId}
                              regionNames={board.regionNames}
                              onPulled={load}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {regionalRows.length > 0 && (
                      <section className="space-y-2">
                        <div className="flex items-baseline gap-2">
                          <h2 className="text-body-lg font-semibold text-foreground">
                            Regional alerts
                          </h2>
                          <span className="text-body-sm tabular-nums text-muted">
                            {regionalRows.length}
                          </span>
                          <span className="hidden text-body-sm text-muted sm:inline">
                            Localized shocks grouped by crisis type.
                          </span>
                        </div>
                        <div className="grid gap-2">
                          {[...groupedRegional.values()].map((group) =>
                            group.length > 1 ? (
                              <RegionalGroupCard
                                key={group[0]!.name}
                                rows={group}
                                selectedId={selectedId}
                                regionNames={board.regionNames}
                                onPulled={load}
                              />
                            ) : (
                              <BoardCard
                                key={group[0]!.id}
                                crisis={group[0]!}
                                selected={group[0]!.id === selectedId}
                                regionNames={board.regionNames}
                                onPulled={load}
                              />
                            )
                          )}
                        </div>
                      </section>
                    )}
                  </div>
                );
              }

              return (
                <section key={section} className="space-y-2">
                  <div className="flex items-baseline gap-2">
                    <h2 className="text-body-lg font-semibold text-foreground">
                      {SECTION_META[section].title}
                    </h2>
                    <span className="text-body-sm tabular-nums text-muted">{rows.length}</span>
                    <span className="hidden text-body-sm text-muted sm:inline">
                      {SECTION_META[section].hint}
                    </span>
                  </div>
                  <div className="grid gap-2">
                    {rows.map((c) => (
                      <BoardCard
                        key={c.id}
                        crisis={c}
                        selected={c.id === selectedId}
                        regionNames={board.regionNames}
                        onPulled={load}
                      />
                    ))}
                  </div>
                </section>
              );
            })}

            {(() => {
              const opportunities = visible.filter(
                (c) => c.status === "active" && c.kind === "opportunity"
              );
              if (opportunities.length === 0) return null;
              return (
                <section className="space-y-2">
                  <div className="flex items-baseline gap-2">
                    <h2 className="text-body-lg font-semibold text-foreground">Opportunities</h2>
                    <span className="text-body-sm tabular-nums text-muted">
                      {opportunities.length}
                    </span>
                    <span className="hidden text-body-sm text-muted sm:inline">
                      International invitations, bids and diplomatic openings.
                    </span>
                  </div>
                  <div className="grid gap-2">
                    {opportunities.map((c) => (
                      <BoardCard
                        key={c.id}
                        crisis={c}
                        selected={c.id === selectedId}
                        regionNames={board.regionNames}
                        onPulled={load}
                      />
                    ))}
                  </div>
                </section>
              );
            })()}

            {visible.length === 0 && (
              <p className="rounded-xl border border-card-border bg-card p-8 text-center text-body text-muted">
                Nothing matches this filter.
              </p>
            )}

            {showWars && (
              <section className="space-y-2">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-body-lg font-semibold text-foreground">Wars</h2>
                  <span className="text-body-sm tabular-nums text-muted">{conflicts.length}</span>
                  <Link
                    href="/world/conflicts/coldwar"
                    className="ml-auto text-body-sm text-muted hover:text-foreground"
                  >
                    Cold War console
                  </Link>
                </div>
                {conflicts.length === 0 ? (
                  <p className="text-body text-muted">No wars are being fought.</p>
                ) : (
                  <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                    {conflicts.map((c) => (
                      <WarRow key={c.id} conflict={c} />
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default function CrisesPage() {
  return (
    <Suspense fallback={null}>
      <CrisisBoardPage />
    </Suspense>
  );
}
