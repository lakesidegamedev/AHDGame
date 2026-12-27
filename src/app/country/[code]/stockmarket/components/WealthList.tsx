"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useState, useMemo } from "react";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { StateFlag } from "@/components/StateFlag";
import { useCurrency } from "@/contexts/CurrencyContext";
import { getCountryIdByName } from "@/lib/constants/countryClientConfig";
import { countryUrl, regionUrl } from "@/lib/urls";
import type { WealthEntry, WealthSortField, WealthSortDir } from "../types";
import { sortableColumnClass } from "@/lib/ui/tableColumns";

const WEALTH_SORT_OPTIONS: { field: WealthSortField; label: string }[] = [
  { field: "totalWealth", label: "Net worth" },
  { field: "stockValue", label: "Stocks" },
  { field: "bondValue", label: "Bonds" },
  { field: "portfolioValue", label: "Portfolio" },
  { field: "cashValue", label: "Cash" },
];

function getRankColor(index: number): string {
  if (index === 0) return "text-gold";
  if (index === 1) return "text-foreground";
  if (index === 2) return "text-warning";
  return "text-muted";
}

function RankChange({ value }: { value: number | null }) {
  if (value == null || value === 0) return <span className="text-body-sm text-muted">-</span>;
  if (value > 0) return <span className="text-body-sm font-medium text-success">▲{value}</span>;
  return <span className="text-body-sm font-medium text-error">▼{Math.abs(value)}</span>;
}

function WealthChange({
  value,
  formatAmount,
}: {
  value: number | null;
  formatAmount: (v: number) => string;
}) {
  if (value == null) return <span className="text-muted">-</span>;
  if (value === 0) return <span className="text-muted">{formatAmount(0)}</span>;
  const color = value > 0 ? "text-success" : "text-error";
  const prefix = value > 0 ? "+" : "";
  return (
    <span className={color}>
      {prefix}
      {formatAmount(value)}
    </span>
  );
}

const PAGE_SIZE = 25;

export function WealthList({ entries }: { entries: WealthEntry[] }) {
  const { formatAmount } = useCurrency();
  const [sortField, setSortField] = useState<WealthSortField>("totalWealth");
  const [sortDir, setSortDir] = useState<WealthSortDir>("desc");
  const [filterText, setFilterText] = useState("");
  const [filterCountry, setFilterCountry] = useState("");
  const [page, setPage] = useState(0);
  // Net Worth is net of line-of-credit debt; gross adds the debt leg back so
  // leveraged players can be compared before borrowing.
  const [showNet, setShowNet] = useState(true);

  const displayWealth = (e: WealthEntry) =>
    showNet ? e.totalWealth : e.totalWealth + (e.locDebtValue ?? 0);

  const countries = useMemo(() => [...new Set(entries.map((e) => e.country))].sort(), [entries]);

  const sortedEntries = useMemo(() => {
    let list = [...entries];
    if (filterText.trim()) {
      const q = filterText.trim().toLowerCase();
      list = list.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.state.toLowerCase().includes(q) ||
          (e.corporation ?? "").toLowerCase().includes(q)
      );
    }
    if (filterCountry) {
      list = list.filter((e) => e.country === filterCountry);
    }
    list.sort((a, b) => {
      const cmp = (a[sortField] ?? 0) - (b[sortField] ?? 0);
      if (cmp !== 0) return sortDir === "desc" ? -cmp : cmp;
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [entries, filterText, filterCountry, sortField, sortDir]);

  const pagedEntries = useMemo(
    () => sortedEntries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
    [sortedEntries, page]
  );
  const totalPages = Math.ceil(sortedEntries.length / PAGE_SIZE);

  const handleSort = (field: WealthSortField) => {
    setPage(0);
    if (field === sortField) {
      setSortDir(sortDir === "desc" ? "asc" : "desc");
    } else {
      setSortField(field);
      setSortDir("desc");
    }
  };

  const topEntry = sortedEntries[0] ?? null;

  return (
    <div className="space-y-5">
      {/* 3-tile wealth snapshot strip */}
      {entries.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
            <div className="text-body-sm font-medium text-muted">
              {filterText || filterCountry ? "Top matching player" : "Wealth leader"}
            </div>
            {topEntry ? (
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <Link
                  href={`/character/${topEntry.sequentialId ?? topEntry.characterId}`}
                  className="inline-flex min-w-0 items-center gap-2 font-semibold text-foreground hover:text-primary hover:underline"
                >
                  <Avatar
                    url={topEntry.avatarUrl}
                    name={topEntry.name}
                    size="h-6 w-6"
                    borderKey={topEntry.borderKey}
                    tintColor={topEntry.tintColor}
                  />
                  <span className="truncate">{topEntry.name}</span>
                </Link>
                <span className="shrink-0 font-mono text-body font-bold tabular-nums text-gold">
                  {formatAmount(displayWealth(topEntry))}
                </span>
              </div>
            ) : (
              <div className="mt-1 text-body text-muted">No match</div>
            )}
          </div>
          <div className="rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
            <div className="text-body-sm font-medium text-muted">Ranked players</div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
              {sortedEntries.length}
              {(filterText || filterCountry) && (
                <span className="ml-1 text-body-sm font-normal text-muted">/ {entries.length}</span>
              )}
            </div>
          </div>
          <div className="rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm font-medium text-muted">Basis</span>
              <div
                className="flex items-center gap-0.5 rounded-lg border border-card-border bg-card-muted p-0.5"
                title="Net subtracts line-of-credit debt; gross compares wealth before borrowing"
              >
                <button
                  type="button"
                  onClick={() => setShowNet(true)}
                  className={`rounded-md px-2 py-0.5 text-body-sm font-semibold transition-colors ${
                    showNet
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Net
                </button>
                <button
                  type="button"
                  onClick={() => setShowNet(false)}
                  className={`rounded-md px-2 py-0.5 text-body-sm font-semibold transition-colors ${
                    !showNet
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Gross
                </button>
              </div>
            </div>
            <div className="mt-1 text-body-sm text-muted">
              {showNet ? "After line-of-credit debt" : "Before borrowing"}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
          <h2 className="text-heading font-bold text-foreground">Wealth leaderboard</h2>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1 sm:w-60">
              <input
                type="search"
                placeholder="Search player, state, corp…"
                value={filterText}
                onChange={(e) => {
                  setFilterText(e.target.value);
                  setPage(0);
                }}
                className="w-full rounded-lg border border-card-border bg-card py-1.5 pl-9 pr-3 text-body transition-all focus:border-primary/60 focus:outline-none focus:ring-1 focus:ring-primary/20"
              />
              <svg
                className="absolute left-3 top-2.5 h-4 w-4 text-muted"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
            </div>
            {countries.length > 1 && (
              <select
                value={filterCountry}
                onChange={(e) => {
                  setFilterCountry(e.target.value);
                  setPage(0);
                }}
                className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body text-foreground focus:border-primary/60 focus:outline-none"
              >
                <option value="">All countries</option>
                {countries.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
            {(filterText || filterCountry) && (
              <button
                type="button"
                onClick={() => {
                  setFilterText("");
                  setFilterCountry("");
                  setPage(0);
                }}
                className="whitespace-nowrap rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-medium text-muted transition-colors hover:text-foreground"
              >
                Clear · {sortedEntries.length}/{entries.length}
              </button>
            )}
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Sort wealth leaderboard"
          className="flex gap-1 overflow-x-auto border-b border-card-border"
        >
          {WEALTH_SORT_OPTIONS.map((opt) => {
            const active = sortField === opt.field;
            return (
              <button
                key={opt.field}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSort(opt.field)}
                className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2 text-body-sm font-medium transition-colors ${
                  active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                {opt.label} {active && (sortDir === "desc" ? "↓" : "↑")}
              </button>
            );
          })}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-body">
            <thead className="bg-card-elevated border-b border-card-border">
              <tr>
                <th className="px-4 py-3 text-muted text-body-sm font-medium w-10">#</th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium">Player</th>
                {WEALTH_SORT_OPTIONS.map((opt, i) => {
                  const hidden =
                    i >= 1 && i <= 2
                      ? sortableColumnClass(sortField === opt.field, "sm")
                      : i >= 3
                        ? sortableColumnClass(sortField === opt.field, "md")
                        : "";
                  return (
                    <th
                      key={opt.field}
                      onClick={() => handleSort(opt.field)}
                      className={`px-4 py-3 font-semibold uppercase text-body-sm tracking-wider text-right cursor-pointer select-none ${hidden} ${
                        sortField === opt.field
                          ? "text-primary"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      {opt.label} {sortField === opt.field && (sortDir === "desc" ? "↓" : "↑")}
                    </th>
                  );
                })}
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right hidden sm:table-cell">
                  6M change
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border">
              {sortedEntries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-muted">
                    No players found.
                  </td>
                </tr>
              ) : (
                pagedEntries.map((entry) => {
                  // Canonical global rank from the snapshot: stable under
                  // filtering, unlike a page-derived position.
                  const rank = entry.rank;
                  const resolvedCountryId = getCountryIdByName(entry.country) ?? entry.country;
                  const profileHref = `/character/${entry.sequentialId ?? entry.characterId}`;
                  return (
                    <tr
                      key={entry.characterId}
                      className="group transition-colors hover:bg-card-elevated/45"
                    >
                      <td className="px-4 py-3">
                        <div className="flex flex-col items-center gap-0.5">
                          <span
                            className={`whitespace-nowrap font-mono font-bold tabular-nums ${getRankColor(rank - 1)}`}
                          >
                            {rank === 1 ? "★ 1" : rank}
                          </span>
                          <RankChange value={entry.rankChange24h} />
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <Link
                            href={profileHref}
                            className="shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                            aria-label={entry.name}
                          >
                            <Avatar
                              url={entry.avatarUrl}
                              name={entry.name}
                              size="h-9 w-9 sm:h-10 sm:w-10"
                              borderKey={entry.borderKey}
                              tintColor={entry.tintColor}
                            />
                          </Link>
                          <div className="flex min-w-0 flex-col">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <Link
                                href={countryUrl(resolvedCountryId)}
                                title={entry.country}
                                className="shrink-0 rounded-sm hover:opacity-80"
                              >
                                <CountryFlag country={resolvedCountryId} size="sm" />
                              </Link>
                              <Link
                                href={profileHref}
                                className="truncate font-bold text-foreground transition-colors hover:text-primary hover:underline"
                              >
                                {entry.name}
                              </Link>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-body-sm text-muted">
                              {entry.state && (
                                <Link
                                  href={regionUrl(resolvedCountryId, entry.state)}
                                  className="inline-flex items-center gap-1 truncate hover:text-foreground hover:underline"
                                >
                                  <StateFlag stateId={entry.state} size="sm" />
                                  <span>{displayCanadianRegionCode(entry.state)}</span>
                                </Link>
                              )}
                              {entry.corporation && (
                                <>
                                  <span aria-hidden>·</span>
                                  <span className="truncate font-medium text-primary/85">
                                    {entry.corporation}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-foreground">
                        {formatAmount(displayWealth(entry))}
                        {(entry.locDebtValue ?? 0) > 0 && (
                          <span className="block text-body-sm font-normal text-muted">
                            −{formatAmount(entry.locDebtValue ?? 0)} debt
                          </span>
                        )}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums text-muted ${sortableColumnClass(sortField === "stockValue", "sm")}`}
                      >
                        {formatAmount(entry.stockValue)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums text-muted ${sortableColumnClass(sortField === "bondValue", "sm")}`}
                      >
                        {formatAmount(entry.bondValue)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums text-muted ${sortableColumnClass(sortField === "portfolioValue", "md")}`}
                      >
                        {formatAmount(entry.portfolioValue)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums text-muted ${sortableColumnClass(sortField === "cashValue", "md")}`}
                      >
                        {formatAmount(entry.cashValue)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums hidden sm:table-cell">
                        <WealthChange value={entry.wealthChange24h} formatAmount={formatAmount} />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-body-sm text-muted">
            {page * PAGE_SIZE + 1}-{Math.min((page + 1) * PAGE_SIZE, sortedEntries.length)} of{" "}
            {sortedEntries.length}
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setPage(page - 1)}
              disabled={page === 0}
              className="px-3 py-1.5 rounded-md text-body-sm font-medium border border-card-border bg-card text-muted hover:text-foreground hover:bg-card-elevated transition-colors disabled:opacity-40 disabled:pointer-events-none"
            >
              ← Prev
            </button>
            <span className="px-3 py-1.5 text-body-sm text-muted">
              {page + 1} / {totalPages}
            </span>
            <button
              onClick={() => setPage(page + 1)}
              disabled={page >= totalPages - 1}
              className="px-3 py-1.5 rounded-md text-body-sm font-medium border border-card-border bg-card text-muted hover:text-foreground hover:bg-card-elevated transition-colors disabled:opacity-40 disabled:pointer-events-none"
            >
              Next →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
