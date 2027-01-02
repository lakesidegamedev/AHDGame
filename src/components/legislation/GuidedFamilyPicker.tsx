"use client";

import { useMemo } from "react";
import { pillClass } from "@/components/ui/selectedState";
import type { CatalogFamily } from "./GuidedLegislationModal";

const QUICK_SEARCH_PREVIEW_LIMIT = 6;

function familySearchText(family: CatalogFamily): string {
  return [
    family.title,
    family.familyId,
    family.currentLaw,
    family.domain,
    ...family.options.map((candidate) => candidate.title),
  ]
    .join(" ")
    .toLowerCase();
}

export function filterLawFamilies(
  families: readonly CatalogFamily[],
  query: string
): CatalogFamily[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...families];
  return families.filter((family) => {
    const haystack = familySearchText(family);
    return tokens.every((token) => haystack.includes(token));
  });
}

function findMatchingOptionTitle(family: CatalogFamily, query: string): string | null {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return null;
  const primaryText = `${family.title} ${family.currentLaw} ${family.domain}`.toLowerCase();
  if (primaryText.includes(trimmed)) return null;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const matched = family.options.find((candidate) => {
    const title = candidate.title.toLowerCase();
    return tokens.every((token) => title.includes(token));
  });
  return matched?.title ?? null;
}

function lawCountLabel(filteredCount: number, totalCount: number, isFiltered: boolean): string {
  const noun = totalCount === 1 ? "law" : "laws";
  if (isFiltered) {
    return `${filteredCount} of ${totalCount} ${noun}`;
  }
  return `${totalCount} ${noun}`;
}

interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  filteredCount: number;
  totalCount: number;
  onSubmit?: () => void;
}

function LawSearchBar({ value, onChange, filteredCount, totalCount, onSubmit }: SearchBarProps) {
  const isFiltered = value.trim().length > 0;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-card-border bg-background px-3 py-1.5 focus-within:border-primary">
      <input
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && onSubmit) {
            event.preventDefault();
            onSubmit();
          }
        }}
        aria-label="Search laws"
        placeholder="Search laws..."
        className="min-w-0 flex-1 rounded-sm bg-transparent py-1 text-body text-foreground placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      />
      <span
        data-testid="law-search-count"
        className="shrink-0 font-mono text-body-sm tabular-nums text-muted"
      >
        {lawCountLabel(filteredCount, totalCount, isFiltered)}
      </span>
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          className="rounded-md px-2 py-0.5 text-body-sm font-medium text-muted hover:bg-card-elevated hover:text-foreground"
        >
          Clear
        </button>
      ) : null}
    </div>
  );
}

function LawFamilyCard({
  family,
  searchQuery,
  onSelect,
}: {
  family: CatalogFamily;
  searchQuery: string;
  onSelect: (familyId: string) => void;
}) {
  const matchedOption = findMatchingOptionTitle(family, searchQuery);
  return (
    <button
      type="button"
      onClick={() => onSelect(family.familyId)}
      className="rounded-xl border border-card-border bg-background/40 p-3.5 text-left transition-colors hover:border-primary"
    >
      <span className="text-body-sm font-semibold text-primary">{family.domain}</span>
      <span className="mt-1 block font-medium text-foreground">{family.title}</span>
      <span className="mt-1.5 block text-body-sm text-muted">Current law: {family.currentLaw}</span>
      {matchedOption ? (
        <span className="mt-1 block text-body-sm text-foreground/80">Option: {matchedOption}</span>
      ) : null}
    </button>
  );
}

export interface GuidedFamilyPickerProps {
  path: "domain" | "metric" | "custom";
  domain: string;
  domains: readonly string[];
  allFamilies: readonly CatalogFamily[];
  matchingFamilies: readonly CatalogFamily[];
  familySearch: string;
  setFamilySearch: (value: string) => void;
  metricLabel?: string;
  onSelectDomain: (domain: string) => void;
  onBrowseAllDomains: () => void;
  onSelectFamily: (familyId: string) => void;
}

export function GuidedFamilyPicker({
  path,
  domain,
  domains,
  allFamilies,
  matchingFamilies,
  familySearch,
  setFamilySearch,
  metricLabel,
  onSelectDomain,
  onBrowseAllDomains,
  onSelectFamily,
}: GuidedFamilyPickerProps) {
  const policyDomains = useMemo(() => {
    const counts = new Map<string, number>();
    for (const candidate of allFamilies) {
      counts.set(candidate.domain, (counts.get(candidate.domain) ?? 0) + 1);
    }
    return domains
      .filter((name) => (counts.get(name) ?? 0) > 0)
      .map((name) => ({ name, count: counts.get(name) ?? 0 }));
  }, [allFamilies, domains]);

  const filteredFamilies = useMemo(
    () => filterLawFamilies(matchingFamilies, familySearch),
    [matchingFamilies, familySearch]
  );

  const trimmedSearch = familySearch.trim();
  const hasSearch = trimmedSearch.length > 0;

  return (
    <div className="space-y-3">
      <LawSearchBar
        value={familySearch}
        onChange={setFamilySearch}
        filteredCount={filteredFamilies.length}
        totalCount={matchingFamilies.length}
      />

      {path === "domain" && policyDomains.length > 0 ? (
        <div role="group" aria-label="Policy domains" className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={domain === ""}
            onClick={() => onSelectDomain("")}
            className={`inline-flex items-center gap-1.5 border px-3 py-1 text-body-sm ${pillClass(domain === "")} ${
              domain === "" ? "border-primary" : "border-card-border bg-card-muted/50"
            }`}
          >
            <span>All domains</span>
            <span className="font-mono tabular-nums opacity-80">{allFamilies.length}</span>
          </button>
          {policyDomains.map((item) => {
            const active = domain === item.name;
            return (
              <button
                key={item.name}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectDomain(item.name)}
                className={`inline-flex items-center gap-1.5 border px-3 py-1 text-body-sm ${pillClass(active)} ${
                  active ? "border-primary" : "border-card-border bg-card-muted/50"
                }`}
              >
                <span>{item.name}</span>
                <span className="font-mono tabular-nums opacity-80">{item.count}</span>
              </button>
            );
          })}
        </div>
      ) : path === "metric" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm">
          {metricLabel ? <span className="text-muted">Metric: {metricLabel}</span> : null}
          <button
            type="button"
            onClick={onBrowseAllDomains}
            className="rounded-lg border border-card-border px-2.5 py-1 text-body-sm text-muted hover:border-primary hover:text-foreground"
          >
            All domains
          </button>
        </div>
      ) : null}

      {filteredFamilies.length > 0 ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {filteredFamilies.map((candidate) => (
            <LawFamilyCard
              key={candidate.familyId}
              family={candidate}
              searchQuery={familySearch}
              onSelect={onSelectFamily}
            />
          ))}
        </div>
      ) : (
        <div
          data-testid="law-search-empty"
          className="rounded-xl border border-card-border bg-background/40 p-5 text-center"
        >
          <p className="text-body text-muted">
            {hasSearch && path === "domain" && domain
              ? `No laws match "${trimmedSearch}" in ${domain}.`
              : hasSearch
                ? `No laws match "${trimmedSearch}".`
                : "No laws found."}
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {hasSearch ? (
              <button
                type="button"
                onClick={() => setFamilySearch("")}
                className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium text-foreground hover:border-primary"
              >
                Clear search
              </button>
            ) : null}
            {path === "domain" && domain ? (
              <button
                type="button"
                onClick={() => onSelectDomain("")}
                className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium text-foreground hover:border-primary"
              >
                {hasSearch ? "Search all domains" : "Show all domains"}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

export interface GuidedStartingPickerProps {
  path: "domain" | "metric" | "custom";
  domain: string;
  metric: string;
  domains: readonly string[];
  metrics: readonly { id: string; name: string; description: string }[];
  allFamilies: readonly CatalogFamily[];
  catalogLoaded: boolean;
  familySearch: string;
  setFamilySearch: (value: string) => void;
  hasQueue: boolean;
  labels: {
    startingHelp: string;
    byDomain: string;
    byMetric: string;
    customBill: string;
  };
  onSelectPath: (nextPath: "domain" | "metric" | "custom") => void;
  onSelectDomain: (domain: string) => void;
  onSelectMetric: (metricId: string) => void;
  onBrowseAll: () => void;
  onQuickSelectFamily: (familyId: string) => void;
}

export function GuidedStartingPicker({
  path,
  domain,
  metric,
  domains,
  metrics,
  allFamilies,
  catalogLoaded,
  familySearch,
  setFamilySearch,
  hasQueue,
  labels,
  onSelectPath,
  onSelectDomain,
  onSelectMetric,
  onBrowseAll,
  onQuickSelectFamily,
}: GuidedStartingPickerProps) {
  const quickMatches = useMemo(
    () => (familySearch.trim() ? filterLawFamilies(allFamilies, familySearch) : []),
    [allFamilies, familySearch]
  );
  const trimmedSearch = familySearch.trim();
  const hasSearch = trimmedSearch.length > 0;

  return (
    <section className="space-y-5">
      <div>
        <h3 className="font-semibold">How do you want to find a law?</h3>
        <p className="mt-1 text-body text-muted">{labels.startingHelp}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {(hasQueue
          ? (["domain", "metric"] as const)
          : (["domain", "metric", "custom"] as const)
        ).map((value) => (
          <button
            key={value}
            type="button"
            disabled={value !== "custom" && !catalogLoaded}
            onClick={() => onSelectPath(value)}
            className={`rounded-lg border px-4 py-2 text-body ${
              path === value ? "border-primary bg-primary/15 text-primary" : "border-card-border"
            }`}
          >
            {value === "custom"
              ? labels.customBill
              : value === "domain"
                ? labels.byDomain
                : labels.byMetric}
          </button>
        ))}
      </div>
      {path === "domain" ? (
        <label className="block max-w-xl text-body text-muted">
          Policy domain
          <select
            value={domain}
            disabled={!catalogLoaded}
            onChange={(event) => onSelectDomain(event.target.value)}
            className="mt-2 w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body text-foreground"
          >
            <option value="">Select a policy domain</option>
            {domains.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <label className="block max-w-xl text-body text-muted">
          Metric to affect
          <select
            value={metric}
            disabled={!catalogLoaded}
            onChange={(event) => onSelectMetric(event.target.value)}
            className="mt-2 w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body text-foreground"
          >
            <option value="">Select a metric</option>
            {metrics.map((candidate) => (
              <option key={candidate.id} value={candidate.id} title={candidate.description}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {catalogLoaded && allFamilies.length > 0 && path !== "custom" ? (
        <div className="space-y-3 border-t border-card-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body-sm font-medium text-muted">Quick search</span>
            <button
              type="button"
              onClick={onBrowseAll}
              className="rounded-lg border border-card-border px-3 py-1 text-body-sm font-medium text-foreground hover:border-primary hover:text-primary"
            >
              Browse all laws
            </button>
          </div>
          <LawSearchBar
            value={familySearch}
            onChange={setFamilySearch}
            filteredCount={hasSearch ? quickMatches.length : allFamilies.length}
            totalCount={allFamilies.length}
            onSubmit={onBrowseAll}
          />
          {hasSearch ? (
            quickMatches.length > 0 ? (
              <div className="space-y-2.5">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {quickMatches.slice(0, QUICK_SEARCH_PREVIEW_LIMIT).map((candidate) => (
                    <LawFamilyCard
                      key={candidate.familyId}
                      family={candidate}
                      searchQuery={familySearch}
                      onSelect={onQuickSelectFamily}
                    />
                  ))}
                </div>
                {quickMatches.length > QUICK_SEARCH_PREVIEW_LIMIT ? (
                  <button
                    type="button"
                    onClick={onBrowseAll}
                    className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium text-primary hover:border-primary"
                  >
                    View all {quickMatches.length} matches
                  </button>
                ) : null}
              </div>
            ) : (
              <div
                data-testid="law-search-empty"
                className="rounded-xl border border-card-border bg-background/40 p-4 text-center"
              >
                <p className="text-body-sm text-muted">
                  No laws match &quot;{trimmedSearch}&quot;.
                </p>
                <button
                  type="button"
                  onClick={() => setFamilySearch("")}
                  className="mt-2 rounded-lg border border-card-border px-3 py-1 text-body-sm font-medium text-foreground hover:border-primary"
                >
                  Clear search
                </button>
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
