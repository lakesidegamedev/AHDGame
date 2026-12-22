"use client";

import { MomentumBarGlyph } from "@/components/maps/MomentumBarGlyph";
import { formatSignedMomentum, formatSupportScore } from "@/lib/maps/momentumBars";
import type { MomentumStageFilter } from "./momentumMapModel";
import type { UseMomentumMapDataResult } from "./useMomentumMapData";

const STAGE_LABELS: Record<MomentumStageFilter, string> = {
  all: "All active",
  general: "General",
  primary: "Primary",
  upcoming: "Upcoming",
};

export function MomentumLayerControls({
  momentum,
  compact = false,
}: {
  momentum: UseMomentumMapDataResult;
  compact?: boolean;
}) {
  const { status, filter, setElectionType, setStage, setPartyId, retry, derived } = momentum;

  if (status === "error") {
    return (
      <div
        role="alert"
        className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
      >
        <span className="text-muted">Could not load candidate momentum for this country.</span>
        <button
          type="button"
          onClick={retry}
          className="font-medium text-primary underline hover:no-underline"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="mb-3 space-y-2.5" data-testid="momentum-layer-controls">
      <div className="flex flex-wrap items-center gap-2.5">
        {derived.raceTypes.length > 0 && (
          <label className="flex items-center gap-2 text-body-sm text-muted">
            <span>Race</span>
            <select
              aria-label="Momentum race type"
              value={filter.electionType}
              onChange={(e) => setElectionType(e.target.value)}
              className="rounded-lg border border-card-border bg-card px-2.5 py-1.5 text-body-sm text-foreground"
            >
              {derived.raceTypes.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {derived.availableStages.length > 1 && (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Election stage">
            {derived.availableStages.map((stage) => {
              const active = filter.stage === stage;
              return (
                <button
                  key={stage}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStage(stage)}
                  className={`rounded-md border px-2.5 py-1 text-body-sm font-medium transition-colors ${
                    active
                      ? "border-transparent bg-primary text-primary-foreground"
                      : "border-card-border bg-card text-muted hover:border-primary/50 hover:text-foreground"
                  }`}
                >
                  {STAGE_LABELS[stage]}
                </button>
              );
            })}
          </div>
        )}

        {derived.availableParties.length > 1 &&
          (filter.stage === "primary" || derived.availableStages.indexOf("general") === -1) && (
            <label className="flex items-center gap-2 text-body-sm text-muted">
              <span>Party</span>
              <select
                aria-label="Primary party filter"
                value={filter.partyId}
                onChange={(e) => setPartyId(e.target.value)}
                className="rounded-lg border border-card-border bg-card px-2.5 py-1.5 text-body-sm text-foreground"
              >
                <option value="">All parties</option>
                {derived.availableParties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}

        {status === "loading" && (
          <span role="status" className="text-body-sm text-muted">
            Loading candidate momentum...
          </span>
        )}
      </div>

      {status === "ready" && derived.raceTypes.length === 0 && (
        <p className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm text-muted">
          No active or upcoming elections with registered candidates yet.
        </p>
      )}

      {derived.nationalRaces.length > 0 && (
        <div
          className="rounded-lg border border-card-border bg-card-elevated p-3"
          data-testid="national-momentum-panel"
        >
          {derived.nationalRaces.map((race) => (
            <div key={race.key} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body-sm font-semibold text-foreground">{race.raceLabel}</span>
                <span className="text-caption uppercase tracking-wide text-muted">
                  {race.stage}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <svg
                  viewBox="-60 -42 120 84"
                  className={compact ? "h-20 w-28 shrink-0" : "h-24 w-36 shrink-0"}
                  aria-label={`${race.raceLabel} momentum bars`}
                >
                  <MomentumBarGlyph
                    bars={race.bars}
                    scaleMax={derived.scaleMax}
                    scale={1.3}
                    layout={{ maxHeight: 28, barWidth: 7, gap: 2 }}
                  />
                </svg>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-body-sm">
                  {race.bars.map((bar) => (
                    <div key={bar.id} className="flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-sm"
                        style={{ backgroundColor: bar.color }}
                      />
                      <span className="font-medium text-foreground">{bar.name}</span>
                      <span className="font-mono text-muted">
                        {formatSignedMomentum(bar.momentum)} ({formatSupportScore(bar.support)})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function MomentumLegend({ momentum }: { momentum: UseMomentumMapDataResult }) {
  const { derived } = momentum;
  if (derived.raceTypes.length === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 text-body-sm text-muted"
      data-testid="momentum-legend"
    >
      <span className="flex items-center gap-1.5 text-foreground">
        <span aria-hidden="true" className="font-mono font-semibold">
          ↑
        </span>
        Up: Support &gt; 50
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="font-mono font-semibold">
          ―
        </span>
        50 baseline
      </span>
      <span className="flex items-center gap-1.5 text-foreground">
        <span aria-hidden="true" className="font-mono font-semibold">
          ↓
        </span>
        Down: Support &lt; 50
      </span>
      <span className="font-mono text-caption text-muted">Scale: ±{derived.scaleMax}</span>
      <span className="text-caption text-muted">
        Campaign Support vs 50 baseline, not vote share or polling
      </span>
      {derived.legendParties.map((party) => (
        <span key={party.id} className="flex items-center gap-1.5">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-sm"
            style={{ backgroundColor: party.color }}
          />
          <span>{party.abbr || party.name}</span>
        </span>
      ))}
    </div>
  );
}
