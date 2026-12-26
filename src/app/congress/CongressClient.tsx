"use client";

import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import Link from "next/link";
import { HeroImage } from "@/components/HeroImage";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { StateFlag } from "@/components/StateFlag";
import { PartyLogo } from "@/components/PartyLogo";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import { countryUrl, partyUrl, regionUrl } from "@/lib/urls";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { CongressCompositionTab } from "./components/CongressCompositionTab";
import { CongressBillsTab } from "./components/CongressBillsTab";
import { CongressLeadershipTab } from "./components/CongressLeadershipTab";
import {
  CHAMBER_HERO,
  type ChamberTab,
  type PageTab,
  type SenateClassFilter,
  type LeaderStrip,
} from "./components/CongressConstants";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { TariffsTab } from "@/components/legislature/TariffsTab";
import { SubsidiesTab } from "@/components/legislature/SubsidiesTab";
import type { CongressMembersResponse } from "@/lib/congress/types";
import type { BillsResponse } from "@/lib/legislature/dto/billDisplay";
import { PILL_SELECTED, PILL_SHAPE } from "@/components/ui/selectedState";

interface USCongressPageProps {
  countryId: CountryId;
  initialChamber?: ChamberTab;
  initialSenateData?: CongressMembersResponse | null;
  initialHouseData?: CongressMembersResponse | null;
  initialLeaders?: LeaderStrip[] | null;
}

export function USCongressPage({
  countryId,
  initialChamber,
  initialSenateData = null,
  initialHouseData = null,
  initialLeaders = null,
}: USCongressPageProps) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [activeTabState, setActiveTabState] = useState<ChamberTab>(
    () => initialChamber ?? (searchParams.get("chamber") === "house" ? "house" : "senate")
  );
  const [pageTabState, setPageTabState] = useState<PageTab>(() =>
    searchParams.get("tab") === "bills"
      ? "bills"
      : searchParams.get("tab") === "leadership"
        ? "leadership"
        : searchParams.get("tab") === "tariffs"
          ? "tariffs"
          : searchParams.get("tab") === "subsidies"
            ? "subsidies"
            : "bills"
  );
  const setPageTab = useCallback(
    (tab: PageTab) => {
      setPageTabState(tab);
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", tab);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [searchParams, router, pathname]
  );
  const pageTab = pageTabState;
  const setActiveTab = useCallback(
    (tab: ChamberTab) => {
      setActiveTabState(tab);
      const params = new URLSearchParams(searchParams.toString());
      params.set("chamber", tab);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [searchParams, router, pathname]
  );
  const activeTab = activeTabState;
  const [senateClassFilter, setSenateClassFilter] = useState<SenateClassFilter>(0);
  const [senateData, setSenateData] = useState<CongressMembersResponse | null>(initialSenateData);
  const [houseData, setHouseData] = useState<CongressMembersResponse | null>(initialHouseData);
  const [leaders, setLeaders] = useState<LeaderStrip[]>(initialLeaders ?? []);
  const [billsCanPropose, setBillsCanPropose] = useState(false);
  const [billsAdminOverride, setBillsAdminOverride] = useState(false);
  const [billsMyChamber, setBillsMyChamber] = useState<"house" | "senate" | null>(null);
  const [billsHasActiveBill, setBillsHasActiveBill] = useState(false);
  const hasInitialActiveData =
    activeTab === "senate" ? initialSenateData !== null : initialHouseData !== null;
  const [loading, setLoading] = useState(!hasInitialActiveData);
  const [error, setError] = useState<{ message: string; details: string[] } | null>(null);
  const fetchedChambersRef = useRef<Set<ChamberTab>>(
    new Set([
      ...(initialSenateData !== null ? (["senate"] as ChamberTab[]) : []),
      ...(initialHouseData !== null ? (["house"] as ChamberTab[]) : []),
    ])
  );
  const fetchedLeadersRef = useRef(initialLeaders !== null);
  const fetchedBillPermissionsRef = useRef<Set<ChamberTab>>(new Set());

  // Sync URL params to state - only update if different to avoid loops
  useEffect(() => {
    const tab = searchParams.get("tab");
    if (tab === "contracts") {
      router.replace(`/country/${countryId.toLowerCase()}/government-contracts?type=extraction`);
      return;
    }
    if (
      (tab === "bills" ||
        tab === "composition" ||
        tab === "leadership" ||
        tab === "tariffs" ||
        tab === "subsidies") &&
      tab !== pageTabState
    ) {
      setPageTabState(tab as typeof pageTabState);
    }
  }, [searchParams, pageTabState, countryId, router]);

  useEffect(() => {
    const chamber = searchParams.get("chamber");
    if ((chamber === "house" || chamber === "senate") && chamber !== activeTabState) {
      setActiveTabState(chamber);
    }
  }, [searchParams, activeTabState]);

  const fetchChamber = useCallback(
    async (chamber: ChamberTab, force = false) => {
      if (!force && fetchedChambersRef.current.has(chamber)) return;
      fetchedChambersRef.current.add(chamber);
      const isCurrentActive = chamber === activeTab;
      if (isCurrentActive) {
        setLoading(true);
      }
      try {
        const countryCode = countryId.toLowerCase();
        const res = await fetch(`/api/country/${countryCode}/congress/members?chamber=${chamber}`, {
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const data: CongressMembersResponse = await res.json();
          if (chamber === "senate") setSenateData(data);
          else setHouseData(data);
        } else {
          fetchedChambersRef.current.delete(chamber);
          const label = chamber === "senate" ? "Senate" : "House";
          setError({
            message: "Failed to load Congress data",
            details: [`${label} data (${res.status})`],
          });
        }
      } catch (err) {
        fetchedChambersRef.current.delete(chamber);
        setError({
          message: "Network error loading Congress data",
          details: [String(err)],
        });
      } finally {
        if (isCurrentActive) setLoading(false);
      }
    },
    [countryId, activeTab]
  );

  const fetchLeaders = useCallback(async (force = false) => {
    if (!force && fetchedLeadersRef.current) return;
    fetchedLeadersRef.current = true;
    try {
      const leadersRes = await fetch("/api/congress/leaders", {
        signal: AbortSignal.timeout(15_000),
      });
      if (leadersRes.ok) {
        const lr = await leadersRes.json();
        setLeaders(
          (lr.leaders ?? []).map((l: LeaderStrip) => ({
            role: l.role,
            label: l.label,
            chamber: l.chamber,
            characterId: l.characterId ?? null,
            sequentialId: l.sequentialId ?? null,
            characterName: l.characterName ?? "",
            party: l.party ?? null,
            partyName: l.partyName,
            partyColor: l.partyColor,
            state: l.state,
            avatarUrl: l.avatarUrl,
            borderKey: l.borderKey ?? null,
            tintColor: l.tintColor ?? null,
            isVacant: l.isVacant ?? !l.characterId,
            isNPP: !!l.isNPP,
          }))
        );
      } else {
        fetchedLeadersRef.current = false;
        setError({
          message: "Failed to load Congress data",
          details: [`Leadership data (${leadersRes.status})`],
        });
      }
    } catch (err) {
      fetchedLeadersRef.current = false;
      setError({
        message: "Network error loading Congress data",
        details: [String(err)],
      });
    }
  }, []);

  const fetchBillPermissions = useCallback(async (chamber: ChamberTab, force = false) => {
    if (!force && fetchedBillPermissionsRef.current.has(chamber)) return;
    fetchedBillPermissionsRef.current.add(chamber);
    try {
      const bRes = await fetch(`/api/congress/bills?chamber=${chamber}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (bRes.ok) {
        const bd: BillsResponse = await bRes.json();
        setBillsCanPropose(bd.canPropose);
        setBillsAdminOverride(bd.adminOverride ?? false);
        setBillsMyChamber(bd.myChamber ?? null);
        setBillsHasActiveBill(bd.hasActiveBill ?? false);
      } else {
        fetchedBillPermissionsRef.current.delete(chamber);
        setError({
          message: "Failed to load Congress data",
          details: [`Bills data (${bRes.status})`],
        });
      }
    } catch (err) {
      fetchedBillPermissionsRef.current.delete(chamber);
      setError({
        message: "Network error loading Congress data",
        details: [String(err)],
      });
    }
  }, []);

  const fetchMembers = useCallback(async () => {
    setError(null);
    await Promise.all([
      fetchChamber(activeTab, true),
      fetchLeaders(true),
      fetchBillPermissions(activeTab, true),
    ]);
  }, [activeTab, fetchChamber, fetchLeaders, fetchBillPermissions]);

  useEffect(() => {
    void fetchChamber(activeTab);
    void fetchLeaders();
  }, [activeTab, fetchChamber, fetchLeaders]);

  useEffect(() => {
    if (pageTab === "bills") {
      void fetchBillPermissions(activeTab);
    }
  }, [pageTab, activeTab, fetchBillPermissions]);

  // ── Stats strip helpers ────────────────────────────────────────────────────
  const getMajorityParty = (data: CongressMembersResponse | null) => {
    if (!data || data.composition.length === 0) return null;
    return data.composition.reduce((a, b) => (a.seats >= b.seats ? a : b));
  };

  const getLeader = (role: string) => leaders.find((l) => l.role === role) ?? null;

  const activeData = activeTab === "senate" ? senateData : houseData;
  const majorityParty = getMajorityParty(activeData);
  const majoritySeats = majorityParty?.seats ?? 0;
  const totalSeats = activeData?.totalSeats;

  const speakerOrSML =
    activeTab === "senate"
      ? getLeader("majority_leader_senate")
      : getLeader("speaker_of_the_house");

  const minorityLeader =
    activeTab === "senate"
      ? getLeader("minority_leader_senate")
      : getLeader("minority_leader_house");

  const PAGE_TABS: { key: PageTab; label: string }[] = [
    { key: "bills", label: "Bills" },
    { key: "composition", label: "Composition" },
    { key: "leadership", label: "Leadership" },
    { key: "tariffs", label: "Tariffs" },
    { key: "subsidies", label: "Subsidies" },
  ];

  const hero = CHAMBER_HERO[activeTab];
  const legislature = COUNTRY_CLIENT_CONFIGS[countryId].legislature;
  const upperChamberLabel = legislature.upperChamber?.shortName ?? "";
  const lowerChamberLabel = legislature.lowerChamber.shortName;

  const renderLeaderCell = (label: string, leader: LeaderStrip | null, vacantNote?: string) => {
    const href =
      leader && !leader.isVacant && leader.characterId
        ? leader.isNPP
          ? `/politicians/npp/${leader.sequentialId ?? leader.characterId}`
          : `/character/${leader.sequentialId ?? leader.characterId}`
        : null;
    return (
      <div className="flex min-w-[200px] flex-1 flex-col justify-center px-5 py-3">
        <span className="text-body-sm font-medium text-muted">{label}</span>
        {leader && !leader.isVacant && leader.characterId && href ? (
          <div className="mt-1 flex items-center gap-2.5 min-w-0">
            <Link
              href={href}
              className="shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              aria-label={leader.characterName}
            >
              <Avatar
                url={leader.avatarUrl}
                name={leader.characterName}
                size="h-8 w-8"
                borderKey={leader.borderKey}
                tintColor={leader.tintColor}
              />
            </Link>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <Link
                  href={href}
                  className="truncate text-body font-semibold text-foreground hover:text-primary hover:underline"
                >
                  {leader.characterName}
                </Link>
                {leader.isNPP && (
                  <Badge color="default" variant="tag">
                    NPP
                  </Badge>
                )}
              </div>
              {(leader.partyName || leader.state) && (
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-muted">
                  {leader.partyName && leader.party ? (
                    <Link
                      href={partyUrl(countryId, leader.party)}
                      className="inline-flex items-center gap-1 font-medium hover:underline"
                      style={{ color: leader.partyColor || undefined }}
                    >
                      <PartyLogo
                        partyId={leader.party}
                        partyColor={leader.partyColor ?? "#888888"}
                        size="h-2 w-2"
                        countryId={countryId}
                      />
                      <span className="truncate">{leader.partyName}</span>
                    </Link>
                  ) : null}
                  {leader.state && (
                    <Link
                      href={regionUrl(countryId, leader.state)}
                      className="inline-flex items-center gap-1 text-muted hover:text-foreground hover:underline"
                    >
                      <StateFlag stateId={leader.state} size="sm" />
                      <span>{leader.state}</span>
                    </Link>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-0.5">
            <span className="text-body-lg font-bold text-muted">Vacant</span>
            {vacantNote && (
              <span className="block max-w-[16rem] text-body-sm text-muted">{vacantNote}</span>
            )}
          </div>
        )}
      </div>
    );
  };

  const majorityPct =
    totalSeats && totalSeats > 0
      ? Math.max(0, Math.min(100, (majoritySeats / totalSeats) * 100))
      : 0;

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8 overflow-x-hidden">
        <h1 className="sr-only">
          {legislature.name} — Membership, legislation, and chamber leadership
        </h1>

        <nav className="mb-3 flex flex-wrap items-center gap-2 text-body-sm text-muted">
          <Link
            href={countryUrl(countryId)}
            className="inline-flex items-center gap-1.5 hover:text-foreground hover:underline"
          >
            <CountryFlag country={countryId} size="sm" />
            <span>{COUNTRY_CLIENT_CONFIGS[countryId].name}</span>
          </Link>
          <span aria-hidden>/</span>
          <span className="text-foreground font-medium">{legislature.name}</span>
        </nav>

        <header className="relative mb-5 overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
          {/* Hero image */}
          <div className="relative h-[175px] w-full sm:h-[220px]">
            <HeroImage
              key={hero.image}
              src={hero.image}
              alt={hero.alt}
              fill
              className="object-cover object-center"
              sizes="(max-width: 1280px) 100vw, 1280px"
              priority
              fetchPriority="high"
            />
            <div
              className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent"
              aria-hidden
            />
            <div className="absolute inset-0 flex flex-col justify-between px-5 sm:px-6 py-4 sm:py-5">
              {/* Top: chamber switcher */}
              <div
                className="flex w-fit gap-1 rounded-full border border-white/30 bg-black/60 p-0.5"
                role="tablist"
                aria-label="Chamber"
              >
                {(["senate", "house"] as ChamberTab[]).map((tab) => (
                  <button
                    key={tab}
                    role="tab"
                    id={`chamber-tab-${tab}`}
                    aria-selected={activeTab === tab}
                    aria-controls="congress-content"
                    onClick={() => setActiveTab(tab)}
                    className={`px-4 py-1.5 text-body focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      activeTab === tab
                        ? `${PILL_SHAPE} ${PILL_SELECTED}`
                        : `${PILL_SHAPE} text-white/70 hover:bg-white/10 hover:text-white`
                    }`}
                  >
                    {tab === "senate" ? upperChamberLabel : lowerChamberLabel}
                  </button>
                ))}
              </div>
              {/* Bottom: title + tagline */}
              <div>
                <h2 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-display">
                  {hero.title}
                </h2>
                <p className="mt-1 text-body text-white/90 drop-shadow sm:text-body-lg">
                  {hero.tagline}
                </p>
              </div>
            </div>
          </div>

          {/* Stats strip */}
          <div className="flex flex-wrap items-stretch divide-y divide-card-border border-t border-card-border md:flex-nowrap md:divide-x md:divide-y-0">
            {/* Majority party */}
            <div className="flex min-w-[160px] flex-col justify-center px-5 py-3">
              <span className="text-body-sm font-medium text-muted">Majority party</span>
              {majorityParty ? (
                <Link
                  href={partyUrl(countryId, majorityParty.party)}
                  className="mt-0.5 inline-flex items-center gap-1.5 text-body-lg font-bold hover:underline"
                  style={{ color: majorityParty.partyColor || undefined }}
                >
                  <PartyLogo
                    partyId={majorityParty.party}
                    partyColor={majorityParty.partyColor || "#888888"}
                    size="h-2.5 w-2.5"
                    countryId={countryId}
                  />
                  <span className="truncate">{majorityParty.partyName}</span>
                </Link>
              ) : (
                <span className="text-body-lg font-bold text-muted">-</span>
              )}
            </div>

            {/* Seats + proportional bar */}
            <div className="flex min-w-[140px] flex-col justify-center px-5 py-3">
              <span className="text-body-sm font-medium text-muted">Majority seats</span>
              <span className="font-mono text-body-lg font-bold tabular-nums">
                {loading || totalSeats === undefined ? "..." : `${majoritySeats} / ${totalSeats}`}
              </span>
              {totalSeats && totalSeats > 0 ? (
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-track">
                  <div
                    className="h-1.5 rounded-full transition-all"
                    style={{
                      width: `${majorityPct}%`,
                      backgroundColor: majorityParty?.partyColor || "var(--color-primary)",
                    }}
                  />
                </div>
              ) : null}
            </div>

            {/* Speaker / Senate Majority Leader */}
            {renderLeaderCell(
              activeTab === "senate" ? `${upperChamberLabel} Leader` : "Speaker",
              speakerOrSML
            )}

            {/* Minority Leader */}
            {renderLeaderCell(
              "Minority leader",
              minorityLeader,
              "Filled by election among players of the party not in power. It stays vacant until one of them stands."
            )}
          </div>
        </header>

        {error && (
          <div className="mb-6 rounded-lg border border-error/40 bg-error/10 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-body-lg font-semibold text-error">{error.message}</h3>
                {error.details.length > 0 && (
                  <ul className="mt-2 space-y-1 text-body-sm text-error/85">
                    {error.details.map((detail, i) => (
                      <li key={i}>• {detail}</li>
                    ))}
                  </ul>
                )}
              </div>
              <button
                onClick={fetchMembers}
                className="shrink-0 rounded-lg bg-error/20 px-3 py-1.5 text-body-sm font-medium text-error hover:bg-error/30 transition-colors"
              >
                Retry
              </button>
            </div>
          </div>
        )}

        <div className="mb-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-card-border">
          {PAGE_TABS.map(({ key, label }) => (
            <button
              key={key}
              role="tab"
              aria-selected={pageTab === key}
              aria-controls="congress-content"
              id={`page-tab-${key}`}
              onClick={() => setPageTab(key)}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
                pageTab === key
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {loading && pageTab === "composition" ? (
          <div
            id="congress-content"
            role="tabpanel"
            aria-labelledby={`page-tab-${pageTab}`}
            className="space-y-6"
          >
            <div className="rounded-xl border border-card-border bg-card p-6">
              <Skeleton className="h-6 w-1/4 mb-4" />
              <Skeleton className="h-[200px] w-full rounded-lg mb-4" />
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3">
                    <Skeleton className="h-4 w-4 rounded-full" />
                    <Skeleton className="h-4 flex-1" />
                    <Skeleton className="h-4 w-12" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div id="congress-content" role="tabpanel" aria-labelledby={`page-tab-${pageTab}`}>
            {pageTab === "composition" && (
              <CongressCompositionTab
                activeTab={activeTab}
                senateData={senateData}
                houseData={houseData}
                senateClassFilter={senateClassFilter}
                setSenateClassFilter={setSenateClassFilter}
                leaders={leaders}
                countryId={countryId}
              />
            )}
            {pageTab === "bills" && (
              <CongressBillsTab
                key={searchParams.get("view")}
                initialStatusFilter={
                  searchParams.get("view") === "confirmations" ? "confirmations" : "all"
                }
                activeTab={activeTab}
                canPropose={billsCanPropose}
                adminOverride={billsAdminOverride}
                myChamber={billsMyChamber}
                hasActiveBill={billsHasActiveBill}
                countryId={countryId}
              />
            )}
            {pageTab === "leadership" && (
              <CongressLeadershipTab activeTab={activeTab} countryId={countryId} />
            )}
            {pageTab === "tariffs" && <TariffsTab countryId={countryId} />}
            {pageTab === "subsidies" && <SubsidiesTab countryId={countryId} />}
          </div>
        )}

        <div className="mt-8">
          <Link
            href="/dashboard"
            className="text-body text-muted hover:text-foreground transition-colors"
          >
            ← Back to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function CongressPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background flex items-center justify-center">
          <p className="text-muted">Loading Congress…</p>
        </div>
      }
    >
      <USCongressPage countryId="US" />
    </Suspense>
  );
}
