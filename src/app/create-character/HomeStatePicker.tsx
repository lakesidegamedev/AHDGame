"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Search, Users } from "lucide-react";
import type { State } from "@/lib/db/types/state";
import { formatPopulation } from "@/lib/utils/formattersCore";
import { medianVoterLeanLabel } from "@/lib/regionLean/medianVoterLean";
import type { PartyLabelSource } from "@/lib/regionLean/partyLabel";
import { compassDistance, type CompassPoint } from "@/lib/registration/alignment";
import { playersHereSuffix } from "../register/components/playerCountLabels";
import { closeStateIds, HomeStateMap } from "./HomeStateMap";

type SortKey = "fit" | "population" | "quiet" | "name";

const SORTS: { value: SortKey; label: string }[] = [
  { value: "fit", label: "Best fit" },
  { value: "population", label: "Largest" },
  { value: "quiet", label: "Fewest players" },
  { value: "name", label: "A-Z" },
];

/** Electorate centre of gravity, when the region has derived leans. */
function electorateOf(state: State): CompassPoint | null {
  if (state.cachedEconomicLean == null || state.cachedSocialLean == null) return null;
  return { economic: state.cachedEconomicLean, social: state.cachedSocialLean };
}

interface HomeStatePickerProps {
  countryId?: string;
  states: State[];
  value: string;
  onChange: (stateId: string) => void;
  playerCounts: Record<string, number>;
  /** Candidate position, used by the "best fit" ordering and close-match highlights. */
  position: CompassPoint;
  /** UK/JP call these regions rather than states. */
  regionNoun: string;
  /** @deprecated Kept optional for caller compatibility; region rows display coarse median voter lean only. */
  parties?: readonly PartyLabelSource[];
}

/**
 * Ranked, filterable region list. Replaces the old native `<select>`: the home
 * region decides the electorate a career is fought in, so its lean, size, and
 * player density belong on screen at the moment of choosing.
 */
export function HomeStatePicker({
  countryId,
  states,
  value,
  onChange,
  playerCounts,
  position,
  regionNoun,
}: HomeStatePickerProps) {
  const closeIds = useMemo(() => closeStateIds(states, position), [states, position]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("fit");

  // Single-region countries (e.g. *_ALL in RP mode) have only one valid home
  // region — auto-select it so players don't get stuck on a pointless picker.
  const singleState = states.length === 1 ? states[0] : null;
  useEffect(() => {
    if (singleState && value !== singleState._id) {
      onChange(singleState._id);
    }
  }, [singleState, value, onChange]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? states.filter((s) => s.name.toLowerCase().includes(q)) : states;

    const decorated = filtered.map((state) => {
      const electorate = electorateOf(state);
      return {
        state,
        electorate,
        distance: electorate ? compassDistance(position, electorate) : null,
        players: playerCounts[state._id] ?? 0,
      };
    });

    const byName = (a: (typeof decorated)[number], b: (typeof decorated)[number]) =>
      a.state.name.localeCompare(b.state.name);

    return decorated.sort((a, b) => {
      switch (sort) {
        case "fit":
          // Regions with no derived lean yet sink below those that have one
          // rather than pretending to be a perfect match at distance 0.
          if (a.distance == null && b.distance == null) return byName(a, b);
          if (a.distance == null) return 1;
          if (b.distance == null) return -1;
          return a.distance - b.distance || byName(a, b);
        case "population":
          return b.state.population - a.state.population || byName(a, b);
        case "quiet":
          return a.players - b.players || byName(a, b);
        default:
          return byName(a, b);
      }
    });
  }, [states, query, sort, position, playerCounts]);

  if (singleState) {
    const electorate = electorateOf(singleState);
    const medianLean = electorate
      ? medianVoterLeanLabel(electorate.economic, electorate.social)
      : null;
    const players = playerCounts[singleState._id] ?? 0;
    return (
      <div className="flex items-center gap-3 rounded-xl border border-primary bg-primary/10 p-4 ring-1 ring-primary/30">
        <span
          aria-hidden
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
        >
          <Check className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-mono text-body-sm uppercase tracking-[0.12em] text-muted">
            National region
          </p>
          <p className="truncate text-body font-semibold text-foreground">{singleState.name}</p>
          {medianLean ? (
            <p className="mt-0.5 truncate font-mono text-body-sm text-foreground/80">
              Median Voter Lean: {medianLean}
            </p>
          ) : (
            <p className="mt-0.5 truncate font-mono text-body-sm text-muted">
              Lean not yet derived
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1 font-mono text-body-sm">
          <span className="rounded-md border border-card-border/70 bg-card px-2 py-0.5 font-semibold text-foreground/90">
            {formatPopulation(singleState.population)}
          </span>
          <span className="inline-flex items-center gap-1 text-muted">
            <Users className="h-3 w-3" aria-hidden />
            {playersHereSuffix(players)}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {countryId && states.length > 0 && (
        <HomeStateMap
          countryId={countryId}
          states={states}
          value={value}
          onSelect={onChange}
          position={position}
          playerCounts={playerCounts}
        />
      )}

      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Filter ${states.length} ${regionNoun}s...`}
            aria-label={`Filter ${regionNoun}s by name`}
            className="w-full rounded-xl border border-card-border bg-card-muted/60 py-2 pl-9 pr-3 text-body text-foreground placeholder:text-muted/70 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30"
          />
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Sort ${regionNoun}s`}>
          {SORTS.map((s) => {
            const active = sort === s.value;
            return (
              <button
                key={s.value}
                type="button"
                aria-pressed={active}
                onClick={() => setSort(s.value)}
                className={`rounded-full border px-3 py-1.5 text-body-sm font-medium transition-colors ${
                  active
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-card-border bg-card-muted/50 text-muted hover:border-primary/40 hover:text-foreground"
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-card-border px-4 py-8 text-center text-body-sm text-muted">
          No {regionNoun}s match &ldquo;{query}&rdquo;.
        </p>
      ) : (
        // A radiogroup rather than a listbox: these are buttons, and exactly
        // one region can be chosen.
        <div
          className="max-h-96 space-y-2 overflow-y-auto pr-1"
          role="radiogroup"
          aria-label={`Home ${regionNoun}`}
        >
          {rows.map(({ state, electorate, players }) => {
            const selected = value === state._id;
            const isClose = closeIds.has(state._id);
            const medianLean = electorate
              ? medianVoterLeanLabel(electorate.economic, electorate.social)
              : null;
            return (
              <div key={state._id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onChange(state._id)}
                  className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                    selected
                      ? "border-primary bg-primary/10 ring-1 ring-primary/30"
                      : "border-card-border bg-card-muted/30 hover:border-primary/40 hover:bg-card-elevated"
                  }`}
                >
                  <span
                    aria-hidden
                    className={`w-1 self-stretch shrink-0 rounded-full ${
                      selected ? "bg-primary" : "bg-card-border"
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-body font-semibold text-foreground">
                        {state.name}
                      </span>
                      {isClose && (
                        <span className="shrink-0 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-body-sm font-medium text-primary">
                          Close match
                        </span>
                      )}
                    </span>
                    {medianLean ? (
                      <span className="mt-0.5 block truncate font-mono text-body-sm text-foreground/80">
                        Median Voter Lean: {medianLean}
                      </span>
                    ) : (
                      <span className="mt-0.5 block truncate font-mono text-body-sm text-muted">
                        Lean not yet derived
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1 font-mono text-body-sm">
                    <span className="rounded-md border border-card-border/70 bg-card px-2 py-0.5 font-semibold text-foreground/90">
                      {formatPopulation(state.population)}
                    </span>
                    <span className="inline-flex items-center gap-1 text-muted">
                      <Users className="h-3 w-3" aria-hidden />
                      {playersHereSuffix(players)}
                    </span>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
