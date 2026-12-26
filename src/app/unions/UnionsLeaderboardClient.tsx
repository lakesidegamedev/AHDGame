"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useHasSession } from "@/contexts/AuthDataContext";
import { HeroImage } from "@/components/HeroImage";
import BackButton from "@/components/BackButton";
import { CountryFlag } from "@/components/CountryFlag";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { UnionEmblem } from "@/components/unions/UnionEmblem";
import { UnionEnforcementDesk } from "@/components/unions/UnionEnforcementDesk";
import { FoundUnionModal } from "@/components/unions/FoundUnionModal";
import { Avatar } from "@/components/Avatar";
import { formatLocalAmountFull } from "@/lib/utils/formattersCore";
import { formatCount } from "@/lib/ui/numbers";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { buildCharacterHref, buildNppHref } from "@/lib/utils/profileUrls";
import { countryUrl } from "@/lib/urls";

interface LeaderboardRow {
  unionId: string;
  name: string;
  countryId?: string;
  countryName: string;
  logoUrl?: string | null;
  sectorType: string;
  sectorLabel: string;
  leaderName: string | null;
  /** Identity of the president, for the avatar and profile link. Null when vacant or the doc is gone. */
  leader: {
    id: string;
    name: string;
    sequentialId: number | null;
    avatarUrl: string | null;
    borderKey: string | null;
    tintColor: string | null;
    isNPP: boolean;
  } | null;
  isVacant: boolean;
  /** Real headcount: workers across this union's sectors, weighted by unionization. */
  members: number;
  /** 0-100, how the membership rates the bargain the union is offering. */
  approval: number;
  treasury: number;
  /** Home currency of the union's country, so funds render as money. */
  currency?: string;
  demandedWageLevel: number | null;
  suspended?: boolean;
}

/** Union ban (player suggestion #93): a country whose unions are outlawed by an enacted ban. */
interface BannedCountry {
  countryId: string;
  countryName: string;
}

/** A country that has unions, an option in the country switcher. */
interface CountryOption {
  countryId: string;
  countryName: string;
}

type StatusFilter = "all" | "led" | "vacant" | "suspended";
type SortKey = "members" | "approval" | "treasury";

const HERO_IMAGE_URL =
  "https://upload.wikimedia.org/wikipedia/commons/thumb/5/59/IWW_demonstration_NY_1914.jpg/1280px-IWW_demonstration_NY_1914.jpg";

export interface UnionsLeaderboardClientProps {
  initialRows?: LeaderboardRow[];
  initialBannedCountries?: BannedCountry[];
  initialAvailableCountries?: CountryOption[];
  initialFounding?: { costLocal: number; actionCost: number } | null;
  initialSelectedCountry?: string | null;
  initialNotEnabled?: boolean;
}

export default function UnionsLeaderboardClient({
  initialRows,
  initialBannedCountries,
  initialAvailableCountries,
  initialFounding,
  initialSelectedCountry = null,
  initialNotEnabled = false,
}: UnionsLeaderboardClientProps = {}) {
  const isSeeded = initialRows !== undefined || initialNotEnabled;
  const hasSession = useHasSession();
  const [rows, setRows] = useState<LeaderboardRow[]>(initialRows ?? []);
  const [bannedCountries, setBannedCountries] = useState<BannedCountry[]>(
    initialBannedCountries ?? []
  );
  const [availableCountries, setAvailableCountries] = useState<CountryOption[]>(
    initialAvailableCountries ?? []
  );
  /** Founding costs as the server prices them, so the modal cannot quote a stale figure. */
  const [founding, setFounding] = useState<{ costLocal: number; actionCost: number } | null>(
    initialFounding ?? null
  );
  // null = "All countries". Defaults to the viewer's country on load.
  const [selectedCountry, setSelectedCountry] = useState<string | null>(initialSelectedCountry);
  const [loading, setLoading] = useState(!isSeeded);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notEnabled, setNotEnabled] = useState(initialNotEnabled);
  const [foundOpen, setFoundOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("members");

  async function loadLeaderboard(country: string | null) {
    setLoading(true);
    setLoadError(null);
    setNotEnabled(false);
    try {
      const qs = country ? `?country=${encodeURIComponent(country)}` : "";
      const res = await fetch(`/api/unions/leaderboard${qs}`);
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 403) {
          setNotEnabled(true);
        } else {
          setLoadError(apiErrorText(data, "Failed to load unions."));
        }
        return;
      }
      setRows(data.unions ?? []);
      setBannedCountries(data.bannedCountries ?? []);
      setAvailableCountries(data.availableCountries ?? []);
      setFounding(data.founding ?? null);
    } catch {
      setLoadError("Network error loading unions.");
    } finally {
      setLoading(false);
    }
  }

  // Default the list to the viewer's own country; fall back to All when not
  // signed in (the switcher still lets anyone browse other countries).
  useEffect(() => {
    if (isSeeded) return;
    let cancelled = false;
    (async () => {
      let country: string | null = null;
      if (hasSession) {
        try {
          const meRes = await fetch("/api/character/me");
          if (meRes.ok) {
            const me = await meRes.json();
            country = me?.character?.countryId ?? me?.countryId ?? null;
          }
        } catch {
          // no session / character, show all unions
        }
      }
      if (cancelled) return;
      setSelectedCountry(country);
      await loadLeaderboard(country);
    })();
    return () => {
      cancelled = true;
    };
  }, [isSeeded, hasSession]);

  function handleCountryChange(value: string) {
    const next = value === "__all__" ? null : value;
    setSelectedCountry(next);
    loadLeaderboard(next);
  }

  const selectedCountryName = useMemo(() => {
    if (!selectedCountry) return "All";
    return (
      availableCountries.find((c) => c.countryId === selectedCountry)?.countryName ??
      selectedCountry
    );
  }, [selectedCountry, availableCountries]);

  // Single-federation countries (e.g. China, the Eastern bloc) name every
  // sector union identically, disambiguate those with the sector so the list
  // isn't a wall of the same name.
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([name]) => name));
  }, [rows]);

  const stats = useMemo(() => {
    const led = rows.filter((r) => !r.isVacant && !r.suspended);
    const totalTreasury = rows.reduce((sum, r) => sum + r.treasury, 0);
    const totalMembers = rows.reduce((sum, r) => sum + r.members, 0);
    const avgApproval = rows.length
      ? rows.reduce((sum, r) => sum + r.approval, 0) / rows.length
      : 0;
    const vacant = rows.filter((r) => r.isVacant && !r.suspended).length;
    const suspended = rows.filter((r) => r.suspended).length;
    return {
      ledCount: led.length,
      vacant,
      suspended,
      totalTreasury,
      totalMembers,
      avgApproval,
    };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (statusFilter === "led" && (r.isVacant || r.suspended)) return false;
      if (statusFilter === "vacant" && (!r.isVacant || r.suspended)) return false;
      if (statusFilter === "suspended" && !r.suspended) return false;
      if (!query) return true;
      return (
        r.name.toLowerCase().includes(query) ||
        r.sectorLabel.toLowerCase().includes(query) ||
        r.countryName.toLowerCase().includes(query) ||
        (r.leader?.name.toLowerCase().includes(query) ?? false) ||
        (r.leaderName?.toLowerCase().includes(query) ?? false)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === "approval") return b.approval - a.approval || b.members - a.members;
      if (sortBy === "treasury") return b.treasury - a.treasury || b.members - a.members;
      return b.members - a.members || b.treasury - a.treasury;
    });
  }, [rows, statusFilter, search, sortBy]);

  const statusTabs: Array<{ value: StatusFilter; label: string; count: number }> = [
    { value: "all", label: "All", count: rows.length },
    { value: "led", label: "Led", count: stats.ledCount },
    { value: "vacant", label: "Vacant", count: stats.vacant },
    ...(stats.suspended > 0
      ? [{ value: "suspended" as const, label: "Suspended", count: stats.suspended }]
      : []),
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="relative overflow-hidden rounded-2xl border border-card-border bg-card shadow-card">
        <div className="relative h-[165px] w-full sm:h-[200px]">
          <HeroImage
            src={HERO_IMAGE_URL}
            alt="Labour union demonstration"
            fill
            className="object-cover"
            style={{ objectPosition: "center 35%" }}
            priority
          />
          <div
            className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/15"
            aria-hidden
          />

          <div className="absolute inset-0 flex flex-col justify-between px-5 py-4 sm:px-6 sm:py-5">
            <div className="flex items-center justify-between gap-2">
              <BackButton iconOnly fallbackLabel="Back" fallbackHref="/dashboard" />
              {!notEnabled && selectedCountry && (
                <button
                  type="button"
                  onClick={() => setFoundOpen(true)}
                  className="shrink-0 rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-semibold text-primary-foreground shadow transition-colors hover:bg-primary/90"
                >
                  Found a Union
                </button>
              )}
            </div>

            <div className="min-w-0">
              <p className="mb-1 flex items-center gap-2 text-body-sm text-white/80 drop-shadow">
                {selectedCountry && (
                  <Link
                    href={countryUrl(selectedCountry)}
                    className="inline-flex items-center gap-1.5 font-medium text-white hover:underline"
                  >
                    <CountryFlag country={selectedCountry} size="sm" />
                    <span>{selectedCountryName}</span>
                  </Link>
                )}
                <span>Organized labour across every industry</span>
              </p>
              <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-display">
                Unions
              </h1>
            </div>
          </div>
        </div>

        {!notEnabled && (
          <div className="grid grid-cols-2 gap-px border-t border-card-border bg-card-border sm:grid-cols-3 lg:grid-cols-5">
            <StatCell label="Led unions" value={String(stats.ledCount)} />
            <StatCell
              label="Vacant"
              value={String(stats.vacant)}
              accent={stats.vacant > 0 ? "text-warning" : undefined}
            />
            <StatCell
              label="Total membership"
              value={formatCount(stats.totalMembers)}
              hint="Real headcount across every union shown: workers in the sectors each one represents, weighted by unionization."
            />
            <StatCell
              label="Avg approval"
              value={`${Math.round(stats.avgApproval)}%`}
              hint="How the membership rates the bargain, averaged across every union shown. Dues push it down, running services pushes it up."
            />
            <StatCell
              label="Total funds"
              value={formatCount(stats.totalTreasury)}
              className="col-span-2 sm:col-span-1"
            />
          </div>
        )}
      </header>

      {/* Union ban (player suggestion #93): banned-state banner. */}
      {bannedCountries.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-error/40 border-l-4 border-l-error bg-error/10 px-4 py-3"
        >
          <span aria-hidden className="mt-0.5 text-error">
            ⚠
          </span>
          <div className="min-w-0 text-body">
            <p className="font-semibold text-error">
              Unions are banned under current law in{" "}
              {bannedCountries.map((c) => c.countryName).join(", ")}.
            </p>
            <p className="mt-0.5 text-body-sm text-muted">
              Affected unions are suspended: leadership, treasuries, and membership are frozen, not
              lost, until the ban is repealed by legislation. Union actions are unavailable and
              unionization is declining while the ban holds.
            </p>
            <p className="mt-1.5 text-body-sm text-foreground">
              To lift a ban, pass a law in that country:{" "}
              {bannedCountries.map((c, i) => (
                <span key={c.countryId}>
                  {i > 0 && ", "}
                  <Link
                    href={`/country/${c.countryId.toLowerCase()}/legislature`}
                    className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-2 hover:text-primary/80"
                  >
                    <CountryFlag country={c.countryId} size="sm" />
                    <span>{c.countryName}</span>
                  </Link>
                </span>
              ))}{" "}
              - propose an <span className="font-medium">Industry</span> bill, check{" "}
              <span className="font-medium">Include union-law provision</span>, and choose{" "}
              <span className="font-medium">Repeal the union ban</span>.
            </p>
          </div>
        </div>
      )}

      {selectedCountry &&
        bannedCountries.some((country) => country.countryId === selectedCountry) && (
          <UnionEnforcementDesk
            countryId={selectedCountry}
            unions={rows.map((row) => ({ unionId: row.unionId, name: row.name }))}
          />
        )}

      {!notEnabled && stats.vacant > 0 && statusFilter === "all" && !loading && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-card-border border-l-4 border-l-warning bg-card px-4 py-3 text-body-sm shadow-card">
          <div className="min-w-0">
            <span className="font-semibold text-foreground">
              {stats.vacant} vacant {stats.vacant === 1 ? "union needs" : "unions need"} leadership
            </span>
            <span className="ml-2 text-muted">
              Run organize drives on a vacant union page to build strength and open its election.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter("vacant")}
            className="shrink-0 rounded-md border border-card-border bg-background px-3 py-1.5 font-medium text-foreground transition-colors hover:bg-card-elevated"
          >
            Show vacant
          </button>
        </div>
      )}

      {!notEnabled && (
        <p className="text-body-sm text-muted">
          Every industry already has a union. Vacant unions need organizers to fund drives and elect
          a president; open a union page to organize or vote.
        </p>
      )}

      <section className="space-y-3">
        <div className="flex flex-col gap-3 border-b border-card-border sm:flex-row sm:items-end sm:justify-between">
          <div
            role="group"
            aria-label="Filter unions by status"
            className="flex items-center gap-1 overflow-x-auto"
          >
            {statusTabs.map((item) => {
              const selected = statusFilter === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setStatusFilter(item.value)}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                    selected
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                  }`}
                >
                  <span>{item.label}</span>
                  <span
                    className={`font-mono text-body-sm tabular-nums ${
                      selected ? "text-primary" : "text-muted"
                    }`}
                  >
                    ({item.count})
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex w-full flex-col gap-2 pb-2 sm:w-auto sm:flex-row sm:items-center">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search unions..."
              aria-label="Search unions by name, sector, or leader"
              className="h-8 w-full min-w-0 rounded-md border border-card-border bg-card px-2.5 text-body-sm text-foreground placeholder:text-muted/70 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary sm:w-44"
            />
            {availableCountries.length > 1 && (
              <select
                value={selectedCountry ?? "__all__"}
                onChange={(e) => handleCountryChange(e.target.value)}
                aria-label="Filter unions by country"
                className="h-8 w-full rounded-md border border-card-border bg-card px-2.5 text-body-sm font-medium text-foreground transition-colors hover:border-primary/50 focus:outline-none focus:ring-1 focus:ring-primary sm:w-auto"
              >
                {availableCountries.map((c) => (
                  <option key={c.countryId} value={c.countryId}>
                    {c.countryName}
                  </option>
                ))}
                <option value="__all__">All countries</option>
              </select>
            )}
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              aria-label="Sort unions"
              className="h-8 w-full rounded-md border border-card-border bg-card px-2.5 text-body-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary sm:w-auto"
            >
              <option value="members">Sort: Membership</option>
              <option value="approval">Sort: Approval</option>
              <option value="treasury">Sort: Funds</option>
            </select>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
          {loading ? (
            <div className="min-h-[420px]">
              <div className="flex items-center gap-4 border-b border-card-border bg-card-elevated/50 px-4 py-3">
                <Skeleton className="h-3 w-4" />
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-3 w-16" />
                <Skeleton className="ml-auto h-3 w-20" />
                <Skeleton className="h-3 w-16" />
              </div>
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="flex items-center gap-4 border-b border-card-border px-4 py-3 last:border-0"
                >
                  <Skeleton className="h-3 w-4 shrink-0" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-28" />
                  </div>
                  <Skeleton className="hidden h-4 w-24 sm:block" />
                  <Skeleton className="h-4 w-12 shrink-0" />
                  <Skeleton className="h-4 w-16 shrink-0" />
                </div>
              ))}
            </div>
          ) : notEnabled ? (
            <div className="p-6">
              <EmptyState
                title="Unions aren't live in this world yet"
                description="Player-run unions are a higher labour-system tier that hasn't been turned on here. Check back after it's enabled."
              />
            </div>
          ) : loadError ? (
            <div className="p-6">
              <EmptyState title="Couldn't load unions" description={loadError} />
            </div>
          ) : rows.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No unions seeded yet"
                description="Unions are created when the world is bootstrapped."
              />
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No unions match this filter"
                description="Clear your search or choose another status tab."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-body-sm">
                <thead>
                  <tr className="border-b border-card-border bg-card-elevated/40 text-left text-body-sm uppercase tracking-[0.06em] text-muted">
                    <th className="hidden w-10 px-4 py-2.5 font-medium sm:table-cell">#</th>
                    <th className="px-4 py-2.5 font-medium">Union</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                      <span className="inline-flex items-center">
                        Leader
                        <Tooltip content="The union president. A vacant union has none; fund organize drives on its page, then vote one in." />
                      </span>
                    </th>
                    <th className="px-4 py-2.5 text-right font-medium">
                      <span className="inline-flex items-center justify-end">
                        Membership
                        <Tooltip content="Real headcount: workers across this union's sectors, weighted by how unionized each one is." />
                      </span>
                    </th>
                    <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                      <span className="inline-flex items-center justify-end">
                        Approval
                        <Tooltip content="How the membership rates the bargain, 0-100%. Dues push it down, running services pushes it up." />
                      </span>
                    </th>
                    <th className="hidden px-4 py-2.5 text-right font-medium md:table-cell">
                      <span className="inline-flex items-center justify-end">
                        Funds
                        <Tooltip content="The union's treasury. Dues flow in each turn; services and recruitment drives are paid out of it." />
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60">
                  {filteredRows.map((r, i) => {
                    const approvalTone =
                      r.approval >= 50
                        ? "text-success"
                        : r.approval >= 30
                          ? "text-warning"
                          : "text-error";
                    const approvalBarTone =
                      r.approval >= 50
                        ? "bg-success"
                        : r.approval >= 30
                          ? "bg-warning"
                          : "bg-error";
                    return (
                      <tr key={r.unionId} className="transition-colors hover:bg-card-elevated/40">
                        <td className="hidden px-4 py-3 font-mono text-body-sm font-semibold tabular-nums text-muted sm:table-cell">
                          {i + 1}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-start gap-3 sm:items-center">
                            <UnionEmblem
                              name={r.name}
                              logoUrl={r.logoUrl}
                              sectorType={r.sectorType}
                              suspended={r.suspended}
                            />
                            <div className="min-w-0">
                              <Link
                                href={`/unions/${r.unionId}`}
                                className="font-semibold text-primary hover:underline"
                              >
                                {duplicateNames.has(r.name)
                                  ? `${r.name} · ${r.sectorLabel}`
                                  : r.name}
                              </Link>
                              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
                                {r.countryId ? (
                                  <Link
                                    href={countryUrl(r.countryId)}
                                    className="inline-flex items-center gap-1 whitespace-nowrap hover:text-primary hover:underline"
                                  >
                                    <CountryFlag country={r.countryId} size="sm" />
                                    <span>{r.countryName}</span>
                                  </Link>
                                ) : (
                                  <span>{r.countryName}</span>
                                )}
                                <span>·</span>
                                <span className="whitespace-nowrap">{r.sectorLabel}</span>
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-muted md:hidden">
                                {r.suspended ? (
                                  <span className="text-error">Suspended</span>
                                ) : r.leader ? (
                                  <span className="inline-flex items-center gap-1">
                                    <Link
                                      href={
                                        r.leader.isNPP
                                          ? buildNppHref({
                                              sequentialId: r.leader.sequentialId ?? undefined,
                                              _id: r.leader.id,
                                            })
                                          : buildCharacterHref({
                                              sequentialId: r.leader.sequentialId ?? undefined,
                                              _id: r.leader.id,
                                            })
                                      }
                                      className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                                    >
                                      <Avatar
                                        url={r.leader.avatarUrl}
                                        name={r.leader.name}
                                        size="h-4 w-4"
                                        initialClassName="text-body-sm"
                                        borderKey={r.leader.borderKey}
                                        tintColor={r.leader.tintColor}
                                      />
                                      <span>{r.leader.name}</span>
                                    </Link>
                                    {r.leader.isNPP && (
                                      <span className="rounded bg-card-elevated px-1 py-0.5 text-body-sm font-medium uppercase leading-none text-muted">
                                        NPP
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <span>{r.leaderName ?? "Vacant"}</span>
                                )}
                                <span>·</span>
                                <span
                                  className={`font-mono font-semibold tabular-nums sm:hidden ${approvalTone}`}
                                >
                                  {Math.round(r.approval)}% appr.
                                </span>
                                <span className="sm:hidden">·</span>
                                <span className="font-mono tabular-nums text-foreground">
                                  {formatLocalAmountFull(
                                    r.treasury,
                                    (r.currency ?? "USD") as CurrencyCode
                                  )}
                                </span>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="hidden px-4 py-3 text-muted md:table-cell">
                          {r.suspended ? (
                            <Badge color="error">Suspended</Badge>
                          ) : r.leader ? (
                            <div className="flex min-w-0 items-center gap-1.5">
                              <Link
                                href={
                                  r.leader.isNPP
                                    ? buildNppHref({
                                        sequentialId: r.leader.sequentialId ?? undefined,
                                        _id: r.leader.id,
                                      })
                                    : buildCharacterHref({
                                        sequentialId: r.leader.sequentialId ?? undefined,
                                        _id: r.leader.id,
                                      })
                                }
                                className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground hover:text-primary hover:underline"
                              >
                                <Avatar
                                  url={r.leader.avatarUrl}
                                  name={r.leader.name}
                                  size="h-6 w-6"
                                  borderKey={r.leader.borderKey}
                                  tintColor={r.leader.tintColor}
                                />
                                <span className="truncate">{r.leader.name}</span>
                              </Link>
                              {r.leader.isNPP && (
                                <span className="shrink-0 rounded bg-card-elevated px-1 py-0.5 text-body-sm font-medium uppercase leading-none text-muted">
                                  NPP
                                </span>
                              )}
                            </div>
                          ) : (
                            (r.leaderName ?? <Badge color="warning">Vacant</Badge>)
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-medium tabular-nums text-foreground">
                          {formatCount(r.members)}
                        </td>
                        <td className="hidden px-4 py-3 text-right sm:table-cell">
                          <div className="inline-flex items-center justify-end gap-2">
                            <div className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-card-border/70 sm:block">
                              <div
                                className={`h-full rounded-full ${approvalBarTone}`}
                                style={{ width: `${Math.min(100, Math.max(0, r.approval))}%` }}
                              />
                            </div>
                            <span
                              className={`w-9 text-right font-mono font-semibold tabular-nums ${approvalTone}`}
                            >
                              {Math.round(r.approval)}%
                            </span>
                          </div>
                        </td>
                        <td className="hidden px-4 py-3 text-right font-mono font-medium tabular-nums text-foreground md:table-cell">
                          {formatLocalAmountFull(r.treasury, (r.currency ?? "USD") as CurrencyCode)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {selectedCountry && (
        <FoundUnionModal
          open={foundOpen}
          onClose={() => setFoundOpen(false)}
          onFounded={() => loadLeaderboard(selectedCountry)}
          countryId={selectedCountry}
          countryName={selectedCountryName}
          foundingCostLocal={founding?.costLocal}
          foundingActionCost={founding?.actionCost}
        />
      )}
    </div>
  );
}

function StatCell({
  label,
  value,
  hint,
  accent,
  className = "",
}: {
  label: string;
  value: string;
  hint?: string;
  accent?: string;
  className?: string;
}) {
  return (
    <div className={`flex min-w-0 flex-col bg-card px-4 py-3 sm:px-5 ${className}`}>
      <span className="inline-flex items-center gap-1 text-body-sm font-medium uppercase leading-tight tracking-[0.06em] text-muted sm:whitespace-nowrap">
        <span>{label}</span>
        {hint && <Tooltip content={hint} />}
      </span>
      <span
        className={`mt-0.5 font-mono text-body-lg font-bold tabular-nums ${accent ?? "text-foreground"}`}
      >
        {value}
      </span>
    </div>
  );
}
