"use client";

import { useMemo, useState } from "react";
import { Check, Search } from "lucide-react";

export interface NppNomineeOption {
  id: string;
  name: string;
  party: string;
  ideologyLabel: string;
  competence: number;
  /** Estimated confirmation likelihood (0 to 100). */
  confirmationOdds: number;
  currentRole?: string | null;
}

export interface NppNomineePickerProps {
  title: string;
  candidates: readonly NppNomineeOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  rpInstantLabel?: string | null;
  emptyMessage?: string;
}

/**
 * Searchable AI-person nominee picker shared across SCOTUS, Cabinet, Head of
 * State, and FOMC nominations. Shows party, ideology, competence, and
 * confirmation odds before committing.
 */
export function NppNomineePicker({
  title,
  candidates,
  selectedId,
  onSelect,
  rpInstantLabel,
  emptyMessage = "No matching AI candidates found.",
}: NppNomineePickerProps) {
  const [query, setQuery] = useState("");
  const [partyFilter, setPartyFilter] = useState<string>("all");

  const parties = useMemo(
    () => [...new Set(candidates.map((c) => c.party).filter(Boolean))].sort(),
    [candidates]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates
      .filter((c) => (partyFilter === "all" ? true : c.party === partyFilter))
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.party.toLowerCase().includes(q) ||
          c.ideologyLabel.toLowerCase().includes(q)
      )
      .sort((a, b) => b.confirmationOdds - a.confirmationOdds || b.competence - a.competence);
  }, [candidates, query, partyFilter]);

  return (
    <section className="space-y-3 rounded-xl border border-card-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body-lg font-semibold text-foreground">{title}</h3>
        {rpInstantLabel && (
          <span className="rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-caption font-medium text-primary">
            {rpInstantLabel}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="relative flex-1">
          <span className="sr-only">Search AI candidates</span>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, party, or ideology..."
            className="w-full rounded-lg border border-card-border bg-background py-2 pl-9 pr-3 text-body-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </label>
        {parties.length > 1 && (
          <select
            aria-label="Filter by party"
            value={partyFilter}
            onChange={(e) => setPartyFilter(e.target.value)}
            className="rounded-lg border border-card-border bg-background px-3 py-2 text-body-sm text-foreground focus:border-primary focus:outline-none"
          >
            <option value="all">All parties</option>
            {parties.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-lg border border-dashed border-card-border p-4 text-center text-body-sm text-muted">
          {emptyMessage}
        </p>
      ) : (
        <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {filtered.map((candidate) => {
            const selected = candidate.id === selectedId;
            const oddsTone =
              candidate.confirmationOdds >= 65
                ? "text-success"
                : candidate.confirmationOdds >= 40
                  ? "text-warning"
                  : "text-danger";
            return (
              <li key={candidate.id}>
                <button
                  type="button"
                  onClick={() => onSelect(candidate.id)}
                  aria-pressed={selected}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    selected
                      ? "border-primary bg-primary/10"
                      : "border-card-border bg-background/50 hover:border-primary/40"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-body-sm font-semibold text-foreground">
                        {candidate.name}
                      </span>
                      {selected && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
                    </div>
                    <div className="text-caption text-muted">
                      {candidate.party} | {candidate.ideologyLabel}
                      {candidate.currentRole ? ` | ${candidate.currentRole}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div
                      className={`font-mono text-body-sm font-semibold tabular-nums ${oddsTone}`}
                    >
                      {Math.round(candidate.confirmationOdds)}% likely
                    </div>
                    <div className="text-caption tabular-nums text-muted">
                      Skill {Math.round(candidate.competence)}
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
