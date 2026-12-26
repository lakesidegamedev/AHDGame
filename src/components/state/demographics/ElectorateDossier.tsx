"use client";

import { useMemo, useState } from "react";
import {
  computeGroupPartyMatches,
  type PartyMatch,
  type RegionPartyPosition,
} from "@/lib/demographics/preferredParty";
import type { BucketProfileSection } from "@/lib/demographics/bucketProfile";
import type { LegislativePriorities } from "@/lib/demographics/legislativePriorities/rules";
import { LegislativePrioritiesEditor } from "./LegislativePrioritiesEditor";

/**
 * Breakdown of a region's electorate, read in Layer-1 buckets.
 *
 * One dimension is shown at a time. Each dimension partitions the same voters,
 * so shares sum to 100 within a dimension but would sum to 100 PER dimension if
 * they were flattened together -- a single mixed list would silently double-count
 * every voter.
 */

interface BucketRowView {
  id: string;
  label: string;
  glyph: string;
  sharePct: number;
  turnout: number;
  legislativePriorities?: LegislativePriorities | null;
  matches: PartyMatch[];
}

function turnoutWord(t: number): string {
  if (t >= 70) return "Reliable";
  if (t >= 50) return "Occasional";
  return "Low-propensity";
}
function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?"
  );
}

export function ElectorateDossier({
  profile,
  regionParties,
  isAdmin = false,
  countryId,
  regionId,
}: {
  profile: BucketProfileSection[];
  regionParties: RegionPartyPosition[];
  isAdmin?: boolean;
  countryId?: string;
  regionId?: string;
}) {
  const [view, setView] = useState<"simple" | "analyst" | "admin">("simple");
  const canEdit =
    isAdmin &&
    Boolean(countryId && regionId) &&
    ["US", "UK", "JP"].includes(countryId?.toUpperCase() ?? "");
  const activeView =
    view === "admin" && !canEdit ? "simple" : view === "analyst" && !isAdmin ? "simple" : view;
  const availableViews = isAdmin
    ? (["simple", "analyst", ...(canEdit ? ["admin" as const] : [])] as const)
    : (["simple"] as const);
  const [savedPriorities, setSavedPriorities] = useState<
    Record<
      string,
      {
        priorities: LegislativePriorities;
        source: LegislativePriorities | null | undefined;
      }
    >
  >({});
  const [dim, setDim] = useState<string>(profile[0]?.dim ?? "");

  const section = profile.find((s) => s.dim === dim) ?? profile[0] ?? null;

  const groups: BucketRowView[] = useMemo(() => {
    if (!section) return [];
    return section.buckets
      .filter((b) => b.sharePct > 0)
      .sort((a, b) => b.sharePct - a.sharePct)
      .map((b) => ({
        id: b.id,
        label: b.label,
        glyph: initials(b.label),
        sharePct: b.sharePct,
        turnout: b.turnout,
        legislativePriorities: b.legislativePriorities,
        matches: isAdmin
          ? computeGroupPartyMatches(b.economicLean, b.socialLean, regionParties)
          : [],
      }));
  }, [section, regionParties, isAdmin]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = groups.find((g) => g.id === selectedId) ?? groups[0] ?? null;
  const selectedKey = `${countryId}:${regionId}:${selected?.id}`;
  const optimistic = savedPriorities[selectedKey];
  // A fresh server profile is authoritative over an older optimistic save.
  const selectedPriorities =
    optimistic && optimistic.source === selected?.legislativePriorities
      ? optimistic.priorities
      : selected?.legislativePriorities;

  if (!section || groups.length === 0) return null;

  return (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card">
      {/* toolbar: title + admin-only view toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-card-border bg-card-muted/30 px-4 py-3">
        <span className="text-body-sm font-medium text-muted">Electorate breakdown</span>
        {availableViews.length > 1 && (
          <div className="flex overflow-hidden rounded-lg border border-card-border">
            {availableViews.map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`px-3.5 py-1.5 text-body-sm font-semibold capitalize transition-colors ${
                  v === "admin"
                    ? activeView === v
                      ? "bg-error/15 text-error"
                      : "bg-error/5 text-error hover:bg-error/10"
                    : activeView === v
                      ? "bg-primary text-primary-foreground border-transparent"
                      : "text-muted hover:text-foreground"
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* dimension selector -- one cut of the electorate at a time */}
      <div className="flex flex-wrap gap-1.5 border-b border-card-border px-4 py-2.5">
        {profile.map((s) => (
          <button
            key={s.dim}
            onClick={() => {
              setDim(s.dim);
              setSelectedId(null);
            }}
            className={`rounded-lg px-3 py-1 text-body-sm font-semibold transition-colors ${
              s.dim === section.dim
                ? "bg-primary text-primary-foreground border-transparent"
                : "text-muted hover:text-foreground"
            }`}
          >
            {s.dimLabel}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,380px)_1fr]">
        {/* population-sorted voter group roster */}
        <div className="max-h-[720px] overflow-y-auto border-b border-card-border md:border-b-0 md:border-r">
          {groups.map((g) => {
            const isSel = g.id === selected?.id;
            return (
              <button
                key={g.id}
                onClick={() => setSelectedId(g.id)}
                className={`flex w-full items-center gap-3 border-l-2 px-4 py-2.5 text-left transition-colors ${
                  isSel
                    ? "border-primary bg-card-elevated/40"
                    : "border-transparent hover:bg-card-elevated/20"
                }`}
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-card-border bg-card-muted/50 text-body-sm font-bold text-foreground">
                  {g.glyph}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-body-sm font-medium text-foreground">
                      {g.label}
                    </span>
                    <span className="shrink-0 text-body-sm font-bold tabular-nums text-foreground">
                      {g.sharePct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-card-border/40">
                    <div
                      className="h-full rounded-full bg-primary/70"
                      style={{ width: `${Math.min(g.sharePct, 100)}%` }}
                    />
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* dossier */}
        {selected && (
          <div className="p-5">
            <div className="mb-4 flex items-start gap-4">
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border border-card-border bg-card-muted/50 text-heading font-bold text-foreground">
                {selected.glyph}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-body-lg font-bold text-foreground">{selected.label}</h3>
                <p className="mt-1 text-body-sm text-muted">
                  {section.dimLabel} · {selected.sharePct.toFixed(1)}% of this region&apos;s voters
                </p>
              </div>
            </div>

            <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-card-border bg-card-muted/30 px-3 py-2.5">
                <div className="text-body-sm font-medium text-muted">Share of electorate</div>
                <div className="text-heading font-bold tabular-nums text-foreground">
                  {selected.sharePct.toFixed(1)}%
                </div>
              </div>
              <div className="rounded-xl border border-card-border bg-card-muted/30 px-3 py-2.5">
                <div className="text-body-sm font-medium text-muted">Turnout habit</div>
                <div className="text-body font-bold text-foreground">
                  {turnoutWord(selected.turnout)}
                </div>
                <div className="text-body-sm text-muted">
                  {selected.turnout.toFixed(0)}% show up
                </div>
              </div>
            </div>

            <p className="mb-4 rounded-xl border border-card-border bg-card-muted/20 px-3 py-2.5 text-body-sm text-muted">
              Run a poll to uncover this group&apos;s economic and social views.
            </p>

            {activeView === "admin" && canEdit && countryId && regionId && selectedPriorities && (
              <LegislativePrioritiesEditor
                key={selectedKey}
                countryId={countryId.toUpperCase()}
                regionId={regionId}
                bucketId={selected.id}
                onSaved={(priorities) =>
                  setSavedPriorities((current) => ({
                    ...current,
                    [selectedKey]: { priorities, source: selected.legislativePriorities },
                  }))
                }
              />
            )}
            {activeView === "admin" && canEdit && !selectedPriorities && (
              <p className="mb-4 text-body-sm text-muted">
                Legislative priorities are not configured for this group.
              </p>
            )}
            {selectedPriorities && activeView !== "admin" && (
              <section aria-label="Legislative priorities" className="mb-4">
                <h4 className="mb-2 text-body-sm font-medium text-muted">Legislative priorities</h4>
                <div className="rounded-xl border border-primary/30 bg-primary/5 px-3 py-3">
                  <div className="mb-1 text-body-sm font-bold uppercase tracking-wide text-primary">
                    Primary
                  </div>
                  <div className="text-body font-semibold text-foreground">
                    {selectedPriorities.primary.lawName}
                  </div>
                  <div className="mt-1 text-body-sm text-muted">
                    Desired level: {selectedPriorities.primary.policyOptionName}
                  </div>
                </div>
                <div className="mb-2 mt-3 text-body-sm font-bold uppercase tracking-wide text-muted">
                  Secondary
                </div>
                <ul className="space-y-2">
                  {selectedPriorities.secondary.map((priority) => (
                    <li
                      key={priority.lawTypeId}
                      className="rounded-xl border border-card-border px-3 py-2.5"
                    >
                      <div className="text-body-sm font-semibold text-foreground">
                        {priority.lawName}
                      </div>
                      <div className="mt-1 text-body-sm text-muted">
                        Desired level: {priority.policyOptionName}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Admin-only analyst party detail */}
            {activeView === "analyst" && isAdmin && (
              <>
                {selected.matches.length > 0 && (
                  <div className="mb-4">
                    <div className="mb-2 text-body-sm font-medium text-muted">Party match</div>
                    <div className="space-y-2">
                      {selected.matches.map((m) => (
                        <div key={m.partyId}>
                          <div className="mb-1 flex items-center justify-between text-body-sm">
                            <span className="flex items-center gap-2 font-medium text-foreground">
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: m.color }}
                              />
                              {m.name}
                            </span>
                            <span className="font-bold tabular-nums" style={{ color: m.color }}>
                              {m.matchPct}%
                            </span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-card-border/40">
                            <div
                              className="h-full rounded-full"
                              style={{ width: `${m.matchPct}%`, backgroundColor: m.color }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
