"use client";

import { displayChamberTotal } from "./displayChamberTotal";
import ImpeachmentPanel from "@/app/whitehouse/ImpeachmentPanel";
import { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  UK_NATIONS,
  UK_REGIONS,
  getUKCouncilName,
} from "@/lib/countries/uk/data/ukRegionDirectory";
import { regionUrl, regionApiSubUrl, countryUrl } from "@/lib/urls";
import { CountryFlag } from "@/components/CountryFlag";
import { StateFlag } from "@/components/StateFlag";
import { Avatar } from "@/components/Avatar";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import { type CountryId, isParliamentarySystem } from "@/lib/constants/countriesCore";
import {
  getCountryOfficeConfig,
  getRegionalBillAssentTitleForState,
} from "@/lib/constants/countryOfficesClient";
import type { BillChamber } from "@/lib/db/types/legislation";
import type {
  LegislatureData,
  StateBillDisplay,
} from "../../../../../../lib/legislature/dto/stateLegislature";
import { BillsTab } from "./components/BillsTab";
import { TabFallback } from "@/components/state/TabFallback";
import { CardSkeleton, ListRowSkeleton } from "@/components/ui/loading-skeletons";
import { Skeleton } from "@/components/ui/Skeleton";
import type { LegislatureCompositionData, LegislatureMember } from "@/components/legislature/types";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

// Composition is the second tab; only opened on a click. The seat chart and its
// party logos stay out of the bills chunk, with the shared tab skeleton holding
// the panel's height while it loads.
const LegislatureCompositionSection = dynamic(
  () =>
    import("@/components/legislature/LegislatureCompositionSection").then((m) => ({
      default: m.LegislatureCompositionSection,
    })),
  { loading: TabFallback }
);

type TabId = "composition" | "bills";

function mapToCompositionData(
  data: LegislatureData,
  totalSeats: number
): LegislatureCompositionData {
  const sortedParties = Object.entries(data.composition).sort((a, b) => b[1].seats - a[1].seats);

  const composition = sortedParties.map(([partyId, party]) => ({
    party: partyId,
    partyName: party.name,
    partyColor: party.color,
    economicPosition: party.economicPosition,
    seats: party.seats,
    countryId: party.countryId as "US" | "UK" | "DE" | undefined,
  }));

  const members: LegislatureMember[] = data.officials.map((o) => ({
    id: o.id,
    characterId: o.characterId ?? null,
    sequentialId: o.sequentialId ?? null,
    characterName: o.characterName ?? "Unknown",
    avatarUrl: o.avatarUrl,
    borderKey: o.borderKey ?? null,
    tintColor: o.tintColor ?? null,
    region: data.state.name,
    party: o.party ?? "independent",
    partyName: o.partyName ?? o.party ?? "Independent",
    partyColor: o.partyColor ?? "#6b7280",
    countryId: (o.countryId ?? "US") as "US" | "UK" | "DE",
    seatsHeld: o.seatsHeld,
    isNPP: o.isNPP,
    isVacant: false,
  }));

  return {
    members,
    composition,
    totalSeats: displayChamberTotal(totalSeats, data.state.filledSeats),
    filledSeats: data.state.filledSeats,
  };
}

export function StateLegislatureClient({
  stateId,
  countryId,
  stateName,
  totalSeats,
  isLoggedIn: _isLoggedIn,
  characterId,
  isAdmin = false,
  legislationVersion,
  canProposeViaPartyNpp = false,
  partyNppUnavailable = false,
  partyNppUsesStateStrength = false,
}: {
  stateId: string;
  countryId: string;
  stateName: string;
  totalSeats: number;
  isLoggedIn: boolean;
  characterId?: string;
  isAdmin?: boolean;
  legislationVersion: "v1" | "v2";
  canProposeViaPartyNpp?: boolean;
  partyNppUnavailable?: boolean;
  partyNppUsesStateStrength?: boolean;
}) {
  const resolveCountryName = useCountryDisplayName();
  const countryDisplayName = resolveCountryName(countryId as CountryId);
  const [activeTab, setActiveTab] = useState<TabId>("bills");
  const [data, setData] = useState<LegislatureData | null>(null);
  const [bills, setBills] = useState<StateBillDisplay[]>([]);
  const [blockedProvisions, setBlockedProvisions] = useState<
    { legislationTypeId: string; policyOptionId: string }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [billsLoading, setBillsLoading] = useState(false);
  const [billsLoaded, setBillsLoaded] = useState(false);
  const [canPropose, setCanPropose] = useState(false);
  const [hasActiveBill, setHasActiveBill] = useState(false);

  const fetchLegislature = useCallback(async () => {
    setLoading(true);
    try {
      const legRes = await fetch(regionApiSubUrl(countryId, stateId, "legislature"), {
        cache: "no-store",
      });

      if (legRes.ok) {
        const legData = await legRes.json();
        setData(legData);

        if (characterId) {
          const holdsSeats = legData.officials.some(
            (o: LegislatureData["officials"][0]) => o.characterId === characterId
          );
          setCanPropose(holdsSeats);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [countryId, stateId, characterId]);

  const fetchBills = useCallback(
    async (force = false) => {
      if (billsLoaded && !force) return;

      setBillsLoading(true);
      try {
        const billsRes = await fetch(regionApiSubUrl(countryId, stateId, "legislature/bills"), {
          cache: "no-store",
        });

        if (billsRes.ok) {
          const billsData = await billsRes.json();
          setBills(billsData.bills);
          setBlockedProvisions(billsData.blockedProvisions ?? []);
          setHasActiveBill(Boolean(billsData.hasActiveBill));
          setBillsLoaded(true);
        }
      } finally {
        setBillsLoading(false);
      }
    },
    [billsLoaded, countryId, stateId]
  );

  useEffect(() => {
    fetchLegislature();
  }, [fetchLegislature]);

  useEffect(() => {
    if (activeTab !== "bills") return;
    void fetchBills();
  }, [activeTab, fetchBills]);

  const ukContext = (() => {
    if (!countryHasFeature("ukUi", countryId)) return null;
    const nation = UK_NATIONS.find((n) => n.id === stateId);
    if (nation?.devolvedBody) {
      return { label: nation.devolvedBody, backHref: regionUrl("UK", stateId) };
    }
    const region = UK_REGIONS.find((r) => r.id === stateId);
    const parentNation = UK_NATIONS.find((n) => n.id === region?.nationId);
    if (parentNation?.devolvedBody) {
      return { label: parentNation.devolvedBody, backHref: regionUrl("UK", stateId) };
    }
    return { label: `${stateName} Legislature`, backHref: regionUrl("UK", stateId) };
  })();

  const votingBillsCount = bills.filter(
    (b) => b.status === "active" || b.status === "veto_override"
  ).length;
  const signedBillsCount = bills.filter(
    (b) => b.status === "signed" || b.status === "enacted"
  ).length;

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: "bills", label: "Bills", count: billsLoaded ? bills.length : undefined },
    { id: "composition", label: "Composition", count: data ? data.officials.length : undefined },
  ];

  const countryConfig = getCountryOfficeConfig(countryId as CountryId);
  // Sub-national chamber key, defaulting to the US-style "stateSenate" when the
  // country has no configured chamber.
  const billChamber = (countryConfig?.subNationalChamber?.key ?? "stateSenate") as BillChamber;
  const subChamber = countryConfig?.subNationalChamber;
  // UK uses per-region council names (Scottish Parliament, Senedd, etc.); other
  // countries with a sub-national chamber use the chamber name directly (US →
  // "State Senate"). The final fallback covers any future country with no
  // configured sub-national chamber. Discriminate UK by the existence of the
  // stateId in UK_REGIONS to stay config-driven (no hardcoded country literal —
  // see local/no-country-literals lint rule).
  const ukRegionEntry = UK_REGIONS.find((r) => r.id === stateId);
  const chamberLabel = (() => {
    if (ukRegionEntry && subChamber) {
      const ukCouncilName = getUKCouncilName(stateId);
      return ukCouncilName === "Regional Council" ? `${stateName} Regional Council` : ukCouncilName;
    }
    if (subChamber) {
      return `${stateName} ${subChamber.name}`;
    }
    return `${stateName} State Senate`;
  })();
  const regionLabel = isParliamentarySystem(countryConfig) ? "Constituency" : "District";

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-7xl px-4 py-8">
        {/* Hero */}
        <div className="mb-6 overflow-hidden rounded-2xl border border-card-border bg-card shadow-card">
          <div className="p-6">
            <nav
              className="mb-2 flex flex-wrap items-center gap-2 text-body-sm text-muted"
              aria-label="Breadcrumb"
            >
              <Link
                href={countryUrl(countryId as CountryId)}
                className="inline-flex items-center gap-1.5 transition-colors hover:text-primary"
              >
                <CountryFlag country={countryId as CountryId} size="sm" />
                <span>{countryDisplayName}</span>
              </Link>
              <span aria-hidden>/</span>
              <Link
                href={ukContext ? ukContext.backHref : regionUrl(countryId, stateId)}
                className="inline-flex items-center gap-1.5 transition-colors hover:text-primary"
              >
                <StateFlag stateId={stateId} size="sm" />
                <span>{stateName}</span>
              </Link>
              <span aria-hidden>/</span>
              <span className="font-medium text-foreground">Legislature</span>
            </nav>
            <h1 className="mb-2 text-display font-bold text-foreground">{chamberLabel}</h1>
            <p className="text-body text-muted">
              <span className="font-mono tabular-nums text-foreground">
                {data ? displayChamberTotal(totalSeats, data.state.filledSeats) : totalSeats}
              </span>{" "}
              Seats
              {data && (
                <>
                  {" "}
                  ·{" "}
                  <span className="font-mono tabular-nums text-foreground">
                    {data.state.filledSeats}
                  </span>{" "}
                  Filled
                </>
              )}
            </p>
            {!ukContext && data?.governor && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-body text-muted">
                <span>{getRegionalBillAssentTitleForState(countryId as CountryId, stateId)}:</span>
                <Avatar url={null} name={data.governor.characterName ?? "Vacant"} size="h-6 w-6" />
                {data.governor.characterId ? (
                  <Link
                    href={`/character/${data.governor.sequentialId ?? data.governor.characterId}`}
                    className="font-medium text-foreground transition-colors hover:text-primary hover:underline"
                  >
                    {data.governor.characterName ?? "Vacant"}
                  </Link>
                ) : (
                  <span className="font-medium text-foreground">
                    {data.governor.characterName ?? "Vacant"}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-px border-t border-card-border bg-card-border sm:grid-cols-4">
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Total seats</div>
              <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                {data ? displayChamberTotal(totalSeats, data.state.filledSeats) : totalSeats}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Filled</div>
              <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                {data ? data.state.filledSeats : "—"}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Voting bills</div>
              <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                {billsLoaded ? votingBillsCount : "—"}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Signed / enacted</div>
              <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                {billsLoaded ? signedBillsCount : "—"}
              </div>
            </div>
          </div>
        </div>

        {getCountryOfficeConfig(countryId as CountryId).governmentType === "presidential" &&
          data?.governor?.characterId && (
            <div className="mb-6">
              <ImpeachmentPanel
                countryId={countryId as CountryId}
                office="governor"
                state={stateId}
                targetName={data.governor.characterName}
                isViewerTarget={characterId === data.governor.characterId}
              />
            </div>
          )}

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Legislature views"
          className="mb-6 flex gap-5 overflow-x-auto border-b border-card-border"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-1 pb-2.5 pt-1 text-body font-medium transition-colors ${
                  active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:text-foreground"
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span className="font-mono text-body-sm tabular-nums text-muted">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        {loading ? (
          // Silhouettes the composition table: search bar row + member rows.
          <CardSkeleton className="min-h-[28rem]">
            <Skeleton className="h-9 w-full max-w-sm mb-4" />
            {Array.from({ length: 6 }).map((_, i) => (
              <ListRowSkeleton key={i} withBadge />
            ))}
          </CardSkeleton>
        ) : activeTab === "composition" ? (
          data ? (
            <LegislatureCompositionSection
              data={mapToCompositionData(data, totalSeats)}
              chamberLabel={chamberLabel}
              showSeatsColumn={true}
              regionLabel={regionLabel}
              searchPlaceholder={`Search ${chamberLabel.toLowerCase()}...`}
              countryId={countryId as CountryId}
            />
          ) : (
            <div className="rounded-xl border border-card-border bg-card p-12 text-center text-muted">
              Composition data unavailable.
            </div>
          )
        ) : billsLoading && !billsLoaded ? (
          // Silhouettes the bills list: stacked bill rows with status badges.
          <CardSkeleton className="min-h-[28rem]">
            {Array.from({ length: 5 }).map((_, i) => (
              <ListRowSkeleton key={i} lines={3} withBadge />
            ))}
          </CardSkeleton>
        ) : (
          <BillsTab
            legislationVersion={legislationVersion}
            canProposeViaPartyNpp={canProposeViaPartyNpp}
            partyNppUnavailable={partyNppUnavailable}
            partyNppUsesStateStrength={partyNppUsesStateStrength}
            bills={bills}
            canPropose={canPropose}
            hasActiveBill={hasActiveBill}
            canVote={canPropose}
            stateId={stateId}
            countryId={countryId}
            blockedProvisions={blockedProvisions}
            onRefresh={() => {
              void fetchBills(true);
            }}
            totalSeats={totalSeats}
            adminOverride={isAdmin}
            billChamber={billChamber}
          />
        )}
      </div>
    </div>
  );
}
