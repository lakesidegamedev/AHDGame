"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useEffect, useMemo } from "react";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import Link from "next/link";
import { useParams } from "next/navigation";
import { getPartyLabel } from "@/lib/utils/politics";
import { ladderWidthPct } from "@/lib/politicians/ladder";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { StateFlag } from "@/components/StateFlag";
import { Skeleton } from "@/components/ui/Skeleton";
import { usePartyCountryMoney } from "@/hooks/usePartyCountryMoney";
import { formatPercent, formatScore } from "@/lib/ui/numbers";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { countryUrl, politiciansApiUrl, regionUrl } from "@/lib/urls";
import type { PoliticianData } from "@/lib/politicians/types";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

interface Props {
  initialPoliticians: PoliticianData[];
  initialStats: { playerCount: number; nppCount: number };
}

type SortOption = "npi" | "favorability" | "funds" | "office" | "name" | "party";
type OfficeFilter = "all" | "federal_exec" | "congress" | "state" | "citizen";
type PoliticianRoster = Props["initialStats"] & { politicians: PoliticianData[] };
type CountryRoster = { country: string; roster?: PoliticianRoster; error?: string };

const ROW_BATCH_SIZE = 50;
const EMPTY_ROSTER: PoliticianData[] = [];

function getOfficeFilters(countryCode: string): { value: OfficeFilter; label: string }[] {
  const cid = countryCode.toUpperCase() as CountryId;
  const config = COUNTRY_CLIENT_CONFIGS[cid];
  const legislatureName = config?.legislature?.name ?? "Congress";
  const isUS = countryHasFeature("usUi", cid);
  const subNationalLabel = isUS ? "State" : "Region";
  return [
    { value: "all", label: "All offices" },
    { value: "federal_exec", label: "Executive" },
    { value: "congress", label: legislatureName },
    { value: "state", label: subNationalLabel },
    { value: "citizen", label: "Citizen" },
  ];
}

/** Higher = more senior office. Used for sort-by-position. */
function getOfficeRank(officeType: string | null): number {
  switch (officeType) {
    case "president":
    case "primeMinister":
    case "uachtaran":
      return 0;
    case "vicePresident":
      return 1;
    case "senate":
    case "sangiin":
    case "seanad":
      return 2;
    case "governor":
    case "ministerPresident":
      return 3;
    case "house":
    case "commons":
    case "shugiin":
    case "bundestag":
    case "dail":
      return 4;
    case "stateSenate":
    case "regionalCouncil":
    case "landtag":
    case "peoplesCongress":
    case "localCouncil":
      return 5;
    case "npcDelegate":
      return 4;
    default:
      return 6; // Private Citizen
  }
}

function getFavClass(fav: number): string {
  if (fav >= 60) return "text-success";
  if (fav >= 40) return "text-warning";
  return "text-error";
}

const SELECT_CLASS =
  "rounded-lg border border-card-border bg-background/50 px-3 py-1.5 text-body-sm font-medium focus:border-primary/60 focus:outline-none transition-all cursor-pointer hover:bg-card-elevated";

export default function PoliticiansClient({ initialPoliticians, initialStats }: Props) {
  const formatPartyCountryMoney = usePartyCountryMoney();
  const { code } = useParams<{ code: string }>();
  const effectiveCountry = code?.toLowerCase() ?? "us";
  const [countryRoster, setCountryRoster] = useState<CountryRoster>(() => ({
    country: effectiveCountry,
    roster: { politicians: initialPoliticians, ...initialStats },
  }));
  const [visibleCount, setVisibleCount] = useState(ROW_BATCH_SIZE);
  const [sortBy, setSortBy] = useState<SortOption>("npi");
  const [hideNPPs, setHideNPPs] = useState(true);
  const [partyFilter, setPartyFilter] = useState("all");
  const [officeFilter, setOfficeFilter] = useState<OfficeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  if (countryRoster.country !== effectiveCountry) {
    setCountryRoster({ country: effectiveCountry });
    setVisibleCount(ROW_BATCH_SIZE);
  }
  const { roster, error } = countryRoster;
  const loading = !roster && !error;
  const politicians = roster?.politicians ?? EMPTY_ROSTER;

  // Build a map from party sequentialId to party name
  const partyNameMap = useMemo(() => {
    const map = new Map<string, string>();
    politicians.forEach((p) => {
      if (p.partyName && !map.has(p.party)) {
        map.set(p.party, p.partyName);
      }
    });
    return map;
  }, [politicians]);

  const partyOptions = useMemo(() => {
    const seen = new Set<string>();
    politicians.forEach((p) => seen.add(p.party));
    // Sort by party name for better UX
    const sorted = [...seen].sort((a, b) => {
      const nameA = partyNameMap.get(a) ?? getPartyLabel(a);
      const nameB = partyNameMap.get(b) ?? getPartyLabel(b);
      return nameA.localeCompare(nameB);
    });
    return ["all", ...sorted];
  }, [politicians, partyNameMap]);

  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    async function fetchPoliticians() {
      try {
        const res = await fetch(politiciansApiUrl(effectiveCountry), { signal: controller.signal });
        const data: unknown = await res.json();
        if (controller.signal.aborted) return;
        setCountryRoster(
          res.ok
            ? { country: effectiveCountry, roster: data as PoliticianRoster }
            : {
                country: effectiveCountry,
                error: apiErrorText(data, "Failed to fetch politicians"),
              }
        );
      } catch {
        if (!controller.signal.aborted) {
          setCountryRoster({
            country: effectiveCountry,
            error: "Network error - please try again",
          });
        }
      }
    }
    void fetchPoliticians();
    return () => controller.abort();
  }, [effectiveCountry, loading]);

  const filteredPoliticians = useMemo(() => {
    return politicians.filter((p) => {
      if (hideNPPs && p.isNPP) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        if (!p.name.toLowerCase().includes(q) && !p.homeStateName.toLowerCase().includes(q))
          return false;
      }

      if (partyFilter !== "all") {
        if (p.party.toLowerCase() !== partyFilter.toLowerCase()) return false;
      }

      if (officeFilter !== "all") {
        const type = p.officeType;
        switch (officeFilter) {
          case "federal_exec":
            if (
              !type ||
              !["president", "vicePresident", "primeMinister", "taoiseach", "uachtaran"].includes(
                type
              )
            )
              return false;
            break;
          case "congress":
            if (
              !type ||
              ![
                "senate",
                "house",
                "commons",
                "shugiin",
                "sangiin",
                "bundestag",
                "dail",
                "seanad",
              ].includes(type)
            )
              return false;
            break;
          case "state":
            if (
              !type ||
              ![
                "governor",
                "stateSenate",
                "regionalCouncil",
                "landtag",
                "ministerPresident",
                "peoplesCongress",
                "localCouncil",
              ].includes(type)
            )
              return false;
            break;
          case "citizen":
            if (type !== null) return false;
            break;
        }
      }

      return true;
    });
  }, [politicians, hideNPPs, searchQuery, partyFilter, officeFilter]);

  const sortedPoliticians = useMemo(() => {
    return [...filteredPoliticians].sort((a, b) => {
      switch (sortBy) {
        case "name":
          return a.name.localeCompare(b.name);
        case "npi":
          return (
            b.nationalInfluence - a.nationalInfluence || b.politicalInfluence - a.politicalInfluence
          );
        case "favorability":
          return b.favorability - a.favorability || b.nationalInfluence - a.nationalInfluence;
        case "funds":
          // NPPs have null funds and sort below funded politicians.
          return (b.funds ?? -1) - (a.funds ?? -1);
        case "office":
          return (
            getOfficeRank(a.officeType) - getOfficeRank(b.officeType) ||
            b.politicalInfluence - a.politicalInfluence
          );
        case "party":
          return a.party.localeCompare(b.party) || b.politicalInfluence - a.politicalInfluence;
        default:
          return 0;
      }
    });
  }, [filteredPoliticians, sortBy]);

  const maxNPI = useMemo(() => {
    if (sortedPoliticians.length === 0) return 1;
    return Math.max(...sortedPoliticians.map((p) => p.nationalInfluence), 1);
  }, [sortedPoliticians]);

  const isRankedSort = sortBy === "npi" || sortBy === "favorability" || sortBy === "funds";
  const showFunds = sortBy === "funds";

  const hasActiveFilters =
    !hideNPPs || partyFilter !== "all" || officeFilter !== "all" || searchQuery.trim() !== "";

  function resetFilters() {
    setVisibleCount(ROW_BATCH_SIZE);
    setHideNPPs(true);
    setPartyFilter("all");
    setOfficeFilter("all");
    setSearchQuery("");
  }

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 overflow-x-hidden">
        <nav className="mb-3 flex flex-wrap items-center gap-2 text-body-sm text-muted">
          <Link
            href={countryUrl(effectiveCountry)}
            className="inline-flex items-center gap-1.5 hover:text-foreground hover:underline"
          >
            <CountryFlag country={effectiveCountry.toUpperCase()} size="sm" />
            <span>
              {COUNTRY_CLIENT_CONFIGS[effectiveCountry.toUpperCase() as CountryId]?.name ??
                effectiveCountry.toUpperCase()}
            </span>
          </Link>
          <span aria-hidden>/</span>
          <span className="font-medium text-foreground">Politicians</span>
        </nav>

        <header className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-heading font-extrabold tracking-tight">Politicians</h1>
            {roster && (
              <>
                <span className="font-mono text-body-sm text-muted">
                  {sortedPoliticians.length} of {politicians.length}
                </span>
                <span className="font-mono text-body-sm text-muted/70">
                  {roster.playerCount} players · {roster.nppCount} NPPs
                </span>
              </>
            )}
          </div>
          <div className="relative w-full max-w-xs sm:w-72">
            <svg
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z"
              />
            </svg>
            <input
              type="text"
              placeholder="Search by name or location…"
              value={searchQuery}
              onChange={(e) => {
                setVisibleCount(ROW_BATCH_SIZE);
                setSearchQuery(e.target.value);
              }}
              className="w-full rounded-lg border border-card-border bg-card py-2 pl-9 pr-9 text-body placeholder:text-muted focus:border-primary/60 focus:outline-none focus:ring-1 focus:ring-primary/20 transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => {
                  setVisibleCount(ROW_BATCH_SIZE);
                  setSearchQuery("");
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted transition-colors hover:text-foreground"
                aria-label="Clear search"
              >
                <svg
                  className="h-4 w-4"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </header>

        <div className="sticky top-20 z-30 mb-5 flex flex-wrap items-center gap-2.5 rounded-xl border border-card-border bg-card/95 px-3.5 py-2.5 shadow-card backdrop-blur supports-[backdrop-filter]:bg-card/80">
          <label className="sr-only" htmlFor="politicians-party-filter">
            Party
          </label>
          <select
            id="politicians-party-filter"
            value={partyFilter}
            onChange={(e) => {
              setVisibleCount(ROW_BATCH_SIZE);
              setPartyFilter(e.target.value);
            }}
            className={SELECT_CLASS}
          >
            {partyOptions.map((party) => (
              <option key={party} value={party}>
                {party === "all"
                  ? "All parties"
                  : (partyNameMap.get(party) ?? getPartyLabel(party))}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="politicians-office-filter">
            Office
          </label>
          <select
            id="politicians-office-filter"
            value={officeFilter}
            onChange={(e) => {
              setVisibleCount(ROW_BATCH_SIZE);
              setOfficeFilter(e.target.value as OfficeFilter);
            }}
            className={SELECT_CLASS}
          >
            {getOfficeFilters(effectiveCountry).map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="politicians-sort">
            Sort
          </label>
          <select
            id="politicians-sort"
            value={sortBy}
            onChange={(e) => {
              setVisibleCount(ROW_BATCH_SIZE);
              setSortBy(e.target.value as SortOption);
            }}
            className={SELECT_CLASS}
          >
            <option value="npi">Sort: National influence</option>
            <option value="favorability">Sort: Favorability</option>
            <option value="funds">Sort: Campaign funds</option>
            <option value="office">Sort: Office rank</option>
            <option value="name">Sort: Name (A to Z)</option>
            <option value="party">Sort: Party</option>
          </select>
          {hasActiveFilters && (
            <button
              onClick={resetFilters}
              className="text-body-sm text-primary transition-colors hover:text-primary-dark hover:underline"
            >
              Clear filters
            </button>
          )}
          <span className="flex-1" />
          <button
            onClick={() => {
              setVisibleCount(ROW_BATCH_SIZE);
              setHideNPPs((v) => !v);
            }}
            aria-pressed={hideNPPs}
            className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-body-sm font-semibold transition-all ${
              hideNPPs
                ? "border-gold/45 bg-gold/10 text-gold"
                : "border-card-border bg-background/50 text-muted hover:border-gold/30 hover:text-foreground"
            }`}
          >
            <span
              className={`relative h-3.5 w-7 rounded-full transition-colors ${
                hideNPPs ? "bg-gold/35" : "bg-track"
              }`}
              aria-hidden
            >
              <span
                className={`absolute top-0.5 h-2.5 w-2.5 rounded-full transition-all ${
                  hideNPPs ? "right-0.5 bg-gold" : "left-0.5 bg-muted"
                }`}
              />
            </span>
            Players only
          </button>
        </div>

        {/* Error */}
        {error && (
          <div className="mb-8 flex items-center gap-2 rounded-xl border border-error/30 bg-error/10 p-4 text-body text-error">
            <svg className="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
              />
            </svg>
            {error}
          </div>
        )}

        {/* Loading */}
        {loading && !error && (
          <div className="overflow-hidden rounded-xl border border-card-border bg-card">
            {Array.from({ length: 10 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-4 border-b border-card-border/50 px-4 py-3 last:border-b-0"
              >
                <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-1/3" />
                  <Skeleton className="h-2.5 w-1/4" />
                </div>
                <Skeleton className="h-2 w-28" />
              </div>
            ))}
          </div>
        )}

        {!loading && !error && (
          <>
            {sortedPoliticians.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-card-border bg-card p-16 text-center shadow-card">
                <h3 className="text-body-lg font-semibold text-foreground">No politicians found</h3>
                <p className="mx-auto mt-1 max-w-sm text-muted">
                  We couldn&apos;t find any politicians matching your current filters. Try adjusting
                  your search criteria.
                </p>
                <button
                  onClick={resetFilters}
                  className="mt-6 rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  Clear all filters
                </button>
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
                {/* Column headers */}
                <div className="grid grid-cols-[1.75rem_minmax(0,1fr)_4.5rem] items-center gap-2.5 sm:grid-cols-[2.5rem_minmax(0,1.5fr)_8.5rem_5.5rem] sm:gap-3.5 border-b border-card-border bg-card-muted px-3 py-2 text-body sm:px-4 font-semibold text-foreground lg:grid-cols-[2.75rem_minmax(0,1.5fr)_9rem_minmax(0,1fr)_8.5rem_5.5rem]">
                  <span className="text-right">#</span>
                  <span>Name</span>
                  <span className="hidden lg:block">Party</span>
                  <span className="hidden lg:block">Office</span>
                  <span className="hidden sm:block">Influence</span>
                  <span
                    className="text-right"
                    title={
                      showFunds
                        ? undefined
                        : "Green at 60% and above, amber from 40%, red below 40%."
                    }
                  >
                    {showFunds ? "Funds" : "Favorability"}
                  </span>
                </div>
                {sortedPoliticians.slice(0, visibleCount).map((politician, index) => {
                  const leader = isRankedSort && index === 0;
                  const profileHref = politician.isNPP
                    ? `/politicians/npp/${politician.id}`
                    : `/character/${politician.sequentialId ?? politician.id}`;
                  return (
                    <div
                      key={politician.id}
                      data-testid="politician-row"
                      className="grid grid-cols-[1.75rem_minmax(0,1fr)_4.5rem] items-center gap-2.5 sm:grid-cols-[2.5rem_minmax(0,1.5fr)_8.5rem_5.5rem] sm:gap-3.5 border-b border-card-border/50 px-3 py-2.5 transition-colors sm:px-4 last:border-b-0 hover:bg-card-elevated/40 lg:grid-cols-[2.75rem_minmax(0,1.5fr)_9rem_minmax(0,1fr)_8.5rem_5.5rem]"
                    >
                      {/* Rank */}
                      <span
                        className={`text-right font-mono text-body font-semibold tabular-nums ${
                          leader ? "text-gold" : isRankedSort ? "text-muted" : "text-muted/50"
                        }`}
                      >
                        {isRankedSort || sortBy === "office" ? index + 1 : "·"}
                      </span>

                      {/* Name + badges + location subline (party·office fold in below lg) */}
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Link
                          href={profileHref}
                          className="shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          aria-label={politician.name}
                        >
                          <Avatar
                            url={politician.avatarUrl}
                            name={politician.name}
                            size="h-9 w-9"
                            className="shrink-0"
                            borderKey={politician.borderKey}
                            tintColor={politician.tintColor}
                          />
                        </Link>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={profileHref}
                              className="truncate text-body font-bold text-foreground hover:text-primary hover:underline"
                            >
                              {politician.name}
                            </Link>
                            {!politician.isNPP ? (
                              <span className="shrink-0 rounded-full border border-gold/40 bg-gold/10 px-1.5 py-px text-body-sm font-bold tracking-wider text-gold">
                                PLAYER
                              </span>
                            ) : (
                              <span className="shrink-0 rounded-full border border-card-border bg-card-elevated px-1.5 py-px text-body-sm font-semibold tracking-wider text-muted">
                                NPP
                              </span>
                            )}
                            {politician.isAdmin && (
                              <span className="shrink-0 rounded-full border border-warning/30 bg-warning/10 px-1.5 py-px text-body-sm font-bold uppercase tracking-wider text-warning">
                                Admin
                              </span>
                            )}
                            {politician.isModerator && !politician.isAdmin && (
                              <span className="shrink-0 rounded-full border border-info/30 bg-info/10 px-1.5 py-px text-body-sm font-bold uppercase tracking-wider text-info">
                                Moderator
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-1.5 text-body-sm text-muted">
                            {politician.homeState ? (
                              <Link
                                href={regionUrl(politician.countryId, politician.homeState)}
                                className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                              >
                                <StateFlag stateId={politician.homeState} size="sm" />
                                <span>{politician.homeStateName}</span>
                              </Link>
                            ) : (
                              <span>{politician.homeStateName}</span>
                            )}
                            <span className="sm:hidden">
                              {"· NPI "}
                              {formatScore(politician.nationalInfluence, 1)}
                            </span>
                            <span className="lg:hidden">
                              {"· "}
                              {politician.partyName ?? getPartyLabel(politician.party)}
                              {politician.currentOffice ? ` · ${politician.currentOffice}` : ""}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Party (own column ≥lg) */}
                      <div className="hidden min-w-0 lg:block">
                        <PartyChip
                          partyName={politician.partyName ?? getPartyLabel(politician.party)}
                          partyColor={politician.partyColor ?? "#888888"}
                          partyId={politician.party}
                          countryId={politician.countryId}
                        />
                      </div>

                      {/* Office (own column ≥lg, from B) */}
                      <span className="hidden truncate text-body-sm font-semibold text-foreground/90 lg:block">
                        {politician.currentOffice || (
                          <span className="font-normal italic text-muted">Private citizen</span>
                        )}
                      </span>

                      {/* NPI rank ladder (folded into the subline on phones) */}
                      <span className="hidden min-w-0 sm:block">
                        <span className="mb-1 flex items-baseline justify-between font-mono text-body-sm text-muted">
                          <abbr
                            title="National Political Influence"
                            className="cursor-help no-underline"
                          >
                            NPI
                          </abbr>
                          <span className="font-semibold text-foreground">
                            {formatScore(politician.nationalInfluence, 1)}
                          </span>
                        </span>
                        <span className="block h-1 rounded-full bg-track">
                          <span
                            className={`block h-1 rounded-full ${leader ? "bg-gold" : "bg-muted"}`}
                            style={{
                              width: `${ladderWidthPct(politician.nationalInfluence, maxNPI)}%`,
                            }}
                          />
                        </span>
                      </span>

                      {/* Favorability (or funds when sorting by funds) */}
                      <span
                        className={`text-right font-mono text-body-sm tabular-nums ${
                          showFunds ? "text-success" : getFavClass(politician.favorability)
                        }`}
                      >
                        {showFunds
                          ? politician.funds !== null
                            ? formatPartyCountryMoney(politician.funds, politician.countryId)
                            : "N/A"
                          : formatPercent(politician.favorability, 0)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            {visibleCount < sortedPoliticians.length && (
              <button
                type="button"
                className="mt-4 rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-primary hover:bg-card-elevated"
                onClick={() => setVisibleCount((count) => count + ROW_BATCH_SIZE)}
              >
                Show more
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
