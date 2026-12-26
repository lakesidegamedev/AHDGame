"use client";

import { PresidentialBillRequests } from "@/app/congress/components/PresidentialBillRequests";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";

import { useHasSession } from "@/contexts/AuthDataContext";
import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useEffect, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { fetchJson } from "@/lib/observability/fetchJson";
import { PartyChip } from "@/app/congress/components/CongressShared";
import ImpeachmentPanel from "./ImpeachmentPanel";
import { VetoMessageModal } from "@/app/country/[code]/region/[id]/office/tabs/legislation/VetoMessageModal";
import { ExecutiveStatusBanner } from "./ExecutiveStatusBanner";
import { useToast } from "@/contexts/ToastContext";
import { Skeleton } from "@/components/ui/Skeleton";
import { CardSkeleton, TabRowSkeleton, ListRowSkeleton } from "@/components/ui/loading-skeletons";
import { Badge } from "@/components/ui/Badge";
import { Figure } from "@/components/ui/Figure";
import { OfficeholderPortrait } from "@/components/OfficeholderPortrait";
import {
  InstitutionMasthead,
  MastheadChip,
  MastheadStat,
} from "@/components/national/InstitutionMasthead";
import type { InstitutionIdentity } from "@/lib/constants/institutionIdentity";
import { hostsSovereigntyReferendums } from "@/lib/referendum/rules/sovereigntyRegions";
import { getExecutiveSurface } from "@/lib/constants/executiveSurface";
import { getExecutiveSeal } from "@/lib/constants/executiveSeals";
import { type CountryId, type GovernmentType } from "@/lib/constants/countriesCore";
import { AdministrationTable } from "@/app/country/[code]/executive/cabinet/AdministrationTable";
import { usePresidentialCabinet } from "@/app/country/[code]/executive/cabinet/usePresidentialCabinet";
import { ExecutiveActivitySection } from "@/app/country/[code]/executive/components/ExecutiveActivitySection";
import { approvalApiUrl, approvalUrl, countryUrl, regionUrl, scotusUrl } from "@/lib/urls";
import { CountryFlag } from "@/components/CountryFlag";
import { StateFlag } from "@/components/StateFlag";
import { ApprovalTooltip } from "@/components/ApprovalTooltip";
import { ApprovalChart } from "@/components/charts/ApprovalChart";
import type { ActiveModifier } from "@/lib/utils/approvalModifiers";
import { useSearchParams } from "next/navigation";
import { useGameClock } from "@/contexts/useGameClock";
import {
  holderHref,
  PRESIDENCY_EXPLAINER_HREF,
  RUNNING_GUIDE_HREF,
  deskDeadlineLabel,
  ExecutiveCard,
  isTabKey,
  type PendingBill,
  type WhiteHouseResponse,
  type Character,
  type TabKey,
} from "./WhiteHouseParts";
export {
  PRESIDENCY_EXPLAINER_HREF,
  RUNNING_GUIDE_HREF,
  deskDeadlineLabel,
} from "./WhiteHouseParts";
import { AdvisoryStrip, type CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";

// Overview is the tab the page opens on. Every other body is one click away and
// pulls its own heavy tree: the orders tab drags the policy effect catalog, the
// demographic weights and the bill provision comparison in with it. Same card
// skeleton the party hub panels use, so the tab body keeps its height while the
// chunk lands.
const PanelFallback = () => (
  <CardSkeleton className="min-h-[240px] space-y-4">
    <Skeleton className="h-5 w-36" />
    <Skeleton className="h-4 w-full" />
    <Skeleton className="h-4 w-3/4" />
    <Skeleton className="h-4 w-1/2" />
  </CardSkeleton>
);

const WhiteHouseOrdersTab = dynamic(
  () => import("./WhiteHouseOrdersTab").then((m) => ({ default: m.WhiteHouseOrdersTab })),
  { loading: PanelFallback }
);
const WhiteHouseAddressTab = dynamic(
  () => import("./WhiteHouseAddressTab").then((m) => ({ default: m.WhiteHouseAddressTab })),
  { loading: PanelFallback }
);
const WhiteHouseEndorsementsTab = dynamic(
  () =>
    import("./WhiteHouseEndorsementsTab").then((m) => ({ default: m.WhiteHouseEndorsementsTab })),
  { loading: PanelFallback }
);
const WhiteHouseSovereigntyTab = dynamic(
  () =>
    import("./WhiteHouseSovereigntyTab").then((m) => ({
      default: m.WhiteHouseSovereigntyTab,
    })),
  { loading: PanelFallback }
);
const ForeignAffairsTab = dynamic(
  () =>
    import("@/app/country/[code]/executive/components/ForeignAffairsTab").then((m) => ({
      default: m.ForeignAffairsTab,
    })),
  { loading: PanelFallback }
);

/**
 * Presidential executive surface. Defaults to the US White House; any other
 * presidential country renders the same shell with its own identity, hero,
 * and country-scoped data (the /api/whitehouse routes take ?country=).
 */
/** Country copy the shell renders, resolved by the server page that already has it. */
export interface ExecutiveChrome {
  countryName: string;
  governmentType: GovernmentType;
  /** Masthead identity for this country's executive, resolved by the server page. */
  executiveIdentity: InstitutionIdentity;
  /** Static term cap for the head of state, or null where it has none. */
  executiveTermLimit: number | null;
  /** True for the United States, whose links and rows differ from the rest. */
  isUs: boolean;
  legislatureName: string;
  legislaturePath: string;
  upperChamberShort: string;
}

export default function WhiteHouseClient({
  countryId = "US",
  chrome,
}: {
  countryId?: CountryId;
  chrome: ExecutiveChrome;
}) {
  const { showToast } = useToast();
  const [data, setData] = useState<WhiteHouseResponse | null>(null);
  /**
   * Apply a `?tab=` that names a PRIVATE tab, once the viewer's flags have loaded.
   *
   * The seed above can only honour the public tabs, because on the first render
   * `data` is null and there is no way to know whether this viewer may open the
   * rest. Without this the peace strip's link would land the president on the
   * overview, which is the bug it exists to fix.
   *
   * Guarded by a ref so it runs once: after that the viewer owns the tab, and a
   * later re-render must not yank them back to whatever the URL said.
   */
  const searchParams = useSearchParams();
  const urlTabApplied = useRef(false);
  useEffect(() => {
    if (urlTabApplied.current || !data) return;
    urlTabApplied.current = true;
    const requested = searchParams.get("tab");
    if (!isTabKey(requested)) return;
    // Mirrors the tab nav's own gating exactly. A URL must not open a tab the
    // viewer has no button for: the `address` and `orders` bodies below carry no
    // guard of their own, because until now `activeTab` could only be set by
    // clicking.
    const openable = requested === "admin" ? data.isAdmin : data.isPresident || data.isAdmin;
    if (openable) setActiveTab(requested);
  }, [data, searchParams]);
  const [bills, setBills] = useState<PendingBill[]>([]);
  const cabinet = usePresidentialCabinet(countryId);
  const [loading, setLoading] = useState(true);
  const [appointModal, setAppointModal] = useState<"president" | "vicePresident" | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [selectedCharId, setSelectedCharId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [resignLoading, setResignLoading] = useState(false);
  const [billActionId, setBillActionId] = useState<string | null>(null);
  const [vetoModalBill, setVetoModalBill] = useState<PendingBill | null>(null);
  // Seeded from `?tab=` so a link can open a specific tab (matches
  // CentralBankClient/CongressClient). Initial state only: clicking a tab does
  // not rewrite the URL. The seed is re-gated once `data` arrives, since viewer
  // flags are not loaded on first render and the `address`/`orders` bodies carry
  // no guard of their own.
  const [activeTab, setActiveTab] = useState<TabKey>(() => {
    const requested = searchParams.get("tab");
    return isTabKey(requested) && (requested === "overview" || requested === "endorsements")
      ? requested
      : "overview";
  });
  const clock = useGameClock();
  const [approval, setApproval] = useState<number | null>(null);
  const [approvalHistory, setApprovalHistory] = useState<
    { turn: number; approval: number; net: number }[]
  >([]);
  const [approvalModifiers, setApprovalModifiers] = useState<ActiveModifier[]>([]);
  const [vpNominateModal, setVpNominateModal] = useState(false);
  const [vpNomineeCharId, setVpNomineeCharId] = useState("");
  const [vpNominateError, setVpNominateError] = useState("");
  const [vpVotingId, setVpVotingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchJson<{
      governmentApproval?: number;
      modifiers?: ActiveModifier[];
      history?: { turn: number; approval: number; net: number }[];
    }>(approvalApiUrl(countryId), { feature: "whitehouse-approval" })
      .catch(() => null)
      .then((json) => {
        if (cancelled) return;
        if (typeof json?.governmentApproval === "number") setApproval(json.governmentApproval);
        if (Array.isArray(json?.modifiers)) setApprovalModifiers(json.modifiers);
        if (Array.isArray(json?.history)) setApprovalHistory(json.history);
      });
    return () => {
      cancelled = true;
    };
  }, [countryId]);

  // Only the President can list enrolled bills; everyone else, including a
  // signed-out visitor, gets a 401 that surfaces as a console error. Fetch the
  // public office data always, and the bill queue only when a session exists.
  const hasSession = useHasSession();

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const countryParam = `?country=${countryId.toLowerCase()}`;
      const [whRes, billsRes] = await Promise.all([
        fetch(`/api/whitehouse${countryParam}`),
        hasSession ? fetch(`/api/whitehouse/bills${countryParam}`) : Promise.resolve(null),
      ]);
      if (whRes.ok) {
        const whData = await whRes.json();
        setData(whData);
      }
      if (billsRes?.ok) {
        const b = await billsRes.json();
        setBills(b.bills ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [countryId, hasSession]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (appointModal && data?.isAdmin) {
      fetch(`/api/admin/officials/appoint?countryId=${countryId}`)
        .then((r) => (r.ok ? r.json() : { characters: [] }))
        .then((d) => setCharacters(d.characters ?? []))
        .catch(() => setCharacters([]));
    }
  }, [appointModal, data?.isAdmin, countryId]);

  useEffect(() => {
    if (vpNominateModal && data?.isPresident) {
      fetch("/api/whitehouse/cabinet/characters")
        .then((r) => (r.ok ? r.json() : { characters: [] }))
        .then((d) => setCharacters(d.characters ?? []))
        .catch(() => setCharacters([]));
    }
  }, [vpNominateModal, data?.isPresident]);

  const handleAppoint = async () => {
    if (!appointModal || !data) return;
    const officialId =
      appointModal === "president" ? data.presidentOfficialId : data.vicePresidentOfficialId;
    if (!officialId) return;

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/officials/appoint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          officialId,
          characterId: selectedCharId || null,
        }),
      });
      const json = await res.json();
      if (res.ok) {
        showToast(json.message ?? "Appointment updated", "success");
        setAppointModal(null);
        setSelectedCharId("");
        await fetchData();
      } else {
        showToast(apiErrorText(json, "Failed to update appointment"), "error");
      }
    } catch {
      showToast("Network error — please try again", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResignVp = async () => {
    if (!data?.vicePresidentOfficialId) return;
    if (
      !confirm(
        "Resign as Vice President? You will vacate the office immediately. If you also hold a House or Senate seat, you will be able to cast that chamber's contingent ballot for your party."
      )
    ) {
      return;
    }

    setResignLoading(true);
    try {
      const res = await fetch(`/api/officials/${data.vicePresidentOfficialId}/resign`, {
        method: "POST",
      });
      const json = await res.json();
      if (res.ok) {
        showToast(json.message ?? "You have resigned as Vice President.", "success");
        await fetchData();
      } else {
        showToast(apiErrorText(json, "Failed to resign"), "error");
      }
    } catch {
      showToast("Network error — please try again", "error");
    } finally {
      setResignLoading(false);
    }
  };

  const handleInitializeExecutive = async () => {
    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/officials/init?type=executive", { method: "POST" });
      const json = await res.json();
      if (res.ok) {
        showToast(json.message ?? "Executive slots initialized", "success");
        await fetchData();
      } else {
        showToast(apiErrorText(json, "Failed to initialize"), "error");
      }
    } catch {
      showToast("Network error — please try again", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleNominateVp = async () => {
    if (!vpNomineeCharId) {
      setVpNominateError("Select a nominee");
      return;
    }
    setSubmitting(true);
    setVpNominateError("");
    try {
      const res = await fetch("/api/whitehouse/vp-nomination", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nomineeCharacterId: vpNomineeCharId }),
      });
      const json = await res.json();
      if (res.ok) {
        showToast(json.message ?? "VP nomination submitted", "success");
        setVpNominateModal(false);
        setVpNomineeCharId("");
        await fetchData();
      } else {
        setVpNominateError(apiErrorText(json, "Failed to submit nomination"));
      }
    } catch {
      setVpNominateError("Network error — please try again");
    } finally {
      setSubmitting(false);
    }
  };

  const handleWithdrawVpNomination = async (nominationId: string) => {
    if (!confirm("Withdraw this VP nomination?")) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/whitehouse/vp-nomination/${nominationId}/withdraw`, {
        method: "POST",
      });
      const json = await res.json();
      if (res.ok) {
        showToast(json.message ?? "Nomination withdrawn", "success");
        await fetchData();
      } else {
        showToast(apiErrorText(json, "Failed to withdraw nomination"), "error");
      }
    } catch {
      showToast("Network error — please try again", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleVpVote = async (nominationId: string, vote: "for" | "against" | "abstain") => {
    setVpVotingId(nominationId);
    try {
      const res = await fetch(`/api/whitehouse/cabinet/nominations/${nominationId}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vote }),
      });
      const json = await res.json();
      if (res.ok) {
        showToast(json.message ?? "Vote recorded", "success");
        await fetchData();
      } else {
        showToast(apiErrorText(json, "Failed to record vote"), "error");
      }
    } catch {
      showToast("Network error — please try again", "error");
    } finally {
      setVpVotingId(null);
    }
  };

  const handleBillAction = async (billId: string, decision: "sign" | "veto") => {
    setBillActionId(billId);
    try {
      const res = await fetch(`/api/whitehouse/bills/${billId}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const json = await res.json();
      if (res.ok) {
        showToast(json.message ?? `Bill ${decision === "sign" ? "signed" : "vetoed"}`, "success");
        await fetchData();
      } else {
        showToast(apiErrorText(json, `Failed to ${decision} bill`), "error");
      }
    } finally {
      setBillActionId(null);
    }
  };

  if (loading || !data) {
    return (
      <div className="min-h-screen bg-background">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 overflow-x-hidden">
          {/* Masthead — photo hero + identity band */}
          <div className="overflow-hidden rounded-2xl border border-card-border shadow-card">
            <Skeleton className="h-[150px] w-full rounded-none sm:h-[185px]" />
            <div className="flex items-center justify-between gap-4 bg-card p-5">
              <div className="space-y-2">
                <Skeleton className="h-6 w-48" />
                <div className="flex gap-2">
                  <Skeleton className="h-5 w-24 rounded-full" />
                  <Skeleton className="h-5 w-20 rounded-full" />
                </div>
              </div>
              <div className="space-y-1.5 text-right">
                <Skeleton className="h-3 w-16 ml-auto" />
                <Skeleton className="h-7 w-14 ml-auto" />
              </div>
            </div>
          </div>

          {/* Tabs */}
          <TabRowSkeleton count={3} className="-mt-2" />

          {/* Executive Leadership — two office plaques */}
          <section className="space-y-3">
            <Skeleton className="h-4 w-44 mb-4" />
            <div className="grid gap-4 sm:grid-cols-2">
              {[0, 1].map((i) => (
                <CardSkeleton key={i}>
                  <ListRowSkeleton lines={2} className="border-0 py-0" />
                  <Skeleton className="h-3 w-40 mt-3" />
                </CardSkeleton>
              ))}
            </div>
          </section>

          {/* Instruments + acts ledger + cabinet roster */}
          <section>
            <Skeleton className="h-4 w-40 mb-4" />
            <CardSkeleton>
              {Array.from({ length: 4 }).map((_, i) => (
                <ListRowSkeleton key={i} withBadge />
              ))}
            </CardSkeleton>
          </section>
        </div>
      </div>
    );
  }

  const needsExecutiveInit =
    data.isAdmin && !data.presidentOfficialId && !data.vicePresidentOfficialId;

  const surface = getExecutiveSurface(countryId);
  const legislaturePath = chrome.legislaturePath;
  const upperChamberShort = chrome.upperChamberShort;
  const administrationChip = data.president
    ? `${data.president.characterName.split(" ").slice(-1)[0]} Administration`
    : null;
  // In-game week + year, not the real-world date — turn length is
  // config-tunable and games start in different years.
  const sinceChip = data.president?.administrationStartGameDate
    ? `since ${data.president.administrationStartGameDate}`
    : null;
  const daysInOffice = data.president?.administrationStartDate
    ? Math.max(
        0,
        Math.floor(
          (Date.now() - new Date(data.president.administrationStartDate).getTime()) / 86_400_000
        )
      )
    : null;

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 overflow-x-hidden">
        {/* Masthead — S photo hero fused with the B identity band */}
        <InstitutionMasthead
          countryId={countryId}
          identity={chrome.executiveIdentity}
          sealImage={getExecutiveSeal(countryId)}
          heroImage={{ src: surface.heroImage, alt: surface.heroAlt }}
          chips={
            <>
              <MastheadChip>
                <Link
                  href={countryUrl(countryId)}
                  className="inline-flex items-center gap-1.5 underline-offset-2 hover:underline"
                >
                  <CountryFlag country={countryId} size="sm" />
                  <span>{chrome.countryName}</span>
                </Link>
              </MastheadChip>
              {administrationChip && <MastheadChip>{administrationChip}</MastheadChip>}
              {data.president && (
                <MastheadChip>
                  <PartyChip
                    partyName={data.president.partyName ?? data.president.party ?? "Independent"}
                    partyColor={data.president.partyColor ?? "#888888"}
                    partyId={data.president.party ?? "independent"}
                    countryId={data.president.countryId ?? countryId}
                  />
                </MastheadChip>
              )}
              {bills.length > 0 && (
                <MastheadChip tone="warning">
                  {bills.length} {bills.length === 1 ? "bill" : "bills"} on the desk
                </MastheadChip>
              )}
              {sinceChip && <MastheadChip tone="mono">{sinceChip}</MastheadChip>}
              <MastheadChip>
                <Link
                  href={PRESIDENCY_EXPLAINER_HREF}
                  className="underline-offset-2 hover:underline"
                >
                  presidential powers ↗
                </Link>
              </MastheadChip>
              <MastheadChip>
                <Link href={RUNNING_GUIDE_HREF} className="underline-offset-2 hover:underline">
                  how to run ↗
                </Link>
              </MastheadChip>
            </>
          }
          rightSlot={
            <MastheadStat
              label="Approval"
              value={
                approval !== null ? (
                  <ApprovalTooltip
                    summary
                    approval={approval}
                    modifiers={approvalModifiers}
                    href={approvalUrl(countryId)}
                  />
                ) : (
                  "—"
                )
              }
              accentSoft={chrome.executiveIdentity.accentSoft}
            />
          }
        />

        <ExecutiveStatusBanner status={data.executiveStatus} />

        {data.president && (
          <ImpeachmentPanel
            countryId={countryId}
            office="president"
            targetCharacterId={data.president.characterId}
            targetName={data.president.characterName}
            isViewerTarget={data.isPresident}
          />
        )}

        {/* Tabs — Address + Orders tabs only visible to President + admin */}
        <nav
          className="-mt-2 flex min-w-0 items-center gap-1 overflow-x-auto border-b border-card-border"
          aria-label="White House sections"
        >
          <TabButton active={activeTab === "overview"} onClick={() => setActiveTab("overview")}>
            Overview
          </TabButton>
          {(data.isPresident || data.isAdmin) && (
            <TabButton active={activeTab === "address"} onClick={() => setActiveTab("address")}>
              Address
            </TabButton>
          )}
          {(data.isPresident || data.isAdmin) && (
            <TabButton active={activeTab === "orders"} onClick={() => setActiveTab("orders")}>
              Executive orders
            </TabButton>
          )}
          {(data.isPresident || data.isAdmin) && (
            <TabButton
              active={activeTab === "endorsements"}
              onClick={() => setActiveTab("endorsements")}
            >
              Endorsements
            </TabButton>
          )}
          {(data.isPresident || data.isAdmin) && (
            <TabButton active={activeTab === "foreign"} onClick={() => setActiveTab("foreign")}>
              Foreign affairs
            </TabButton>
          )}
          {(data.isPresident || data.isAdmin) && hostsSovereigntyReferendums(countryId) && (
            <TabButton
              active={activeTab === "sovereignty"}
              onClick={() => setActiveTab("sovereignty")}
            >
              Sovereignty
            </TabButton>
          )}
          {data.isAdmin && (
            <div className="ml-auto flex shrink-0 items-center pl-2 pb-1">
              <TabButton
                active={activeTab === "admin"}
                onClick={() => setActiveTab("admin")}
                variant="admin"
              >
                Admin
              </TabButton>
            </div>
          )}
        </nav>

        {activeTab === "address" && (data.isPresident || data.isAdmin) && (
          <WhiteHouseAddressTab countryId={countryId} />
        )}
        {activeTab === "orders" && <WhiteHouseOrdersTab countryId={countryId} />}
        {activeTab === "endorsements" && <WhiteHouseEndorsementsTab countryId={countryId} />}

        {activeTab === "foreign" && (data.isPresident || data.isAdmin) && (
          <ForeignAffairsTab
            countryId={countryId as CountryId}
            canAct={data.isPresident || data.isAdmin}
          />
        )}

        {activeTab === "sovereignty" &&
          (data.isPresident || data.isAdmin) &&
          hostsSovereigntyReferendums(countryId) && (
            <WhiteHouseSovereigntyTab countryId={countryId} />
          )}

        {activeTab === "admin" && data.isAdmin && (
          <div data-testid="whitehouse-admin-tab" className="space-y-6">
            {needsExecutiveInit && (
              <div className="rounded-xl border border-warning/40 bg-warning/10 p-4">
                <p className="text-body text-foreground mb-3">
                  <strong>Admin:</strong> President and Vice President slots have not been created
                  yet. Initialize them to enable appointments.
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={handleInitializeExecutive}
                    disabled={submitting}
                    className="rounded-lg border border-warning/50 bg-warning/15 px-4 py-2 text-body font-semibold text-warning hover:bg-warning/25 disabled:opacity-50 transition-colors"
                  >
                    Initialize president &amp; VP slots
                  </button>
                </div>
              </div>
            )}
            <section>
              <h2 className="text-body font-semibold text-muted mb-4">
                Executive appointments (admin)
              </h2>
              <div className="grid gap-6 sm:grid-cols-2">
                <ExecutiveCard
                  title={`President of ${chrome.countryName}`}
                  data={data.president}
                  officialId={data.presidentOfficialId}
                  onAppoint={() => setAppointModal("president")}
                  isAdmin={data.isAdmin}
                  onInitialize={handleInitializeExecutive}
                  needsInit={needsExecutiveInit}
                />
                <ExecutiveCard
                  title="Vice president"
                  data={data.vicePresident}
                  officialId={data.vicePresidentOfficialId}
                  onAppoint={() => setAppointModal("vicePresident")}
                  isAdmin={data.isAdmin}
                  onInitialize={handleInitializeExecutive}
                  needsInit={needsExecutiveInit}
                />
              </div>
            </section>
          </div>
        )}

        {activeTab === "overview" &&
          (() => {
            const advisories: CountryAdvisoryItem[] = [];
            if (data.isPresident || data.isAdmin) {
              if (bills.length > 0) {
                advisories.push({
                  id: "whitehouse-bills",
                  tag: "Desk",
                  tone: "warning",
                  summary: `${bills.length} ${bills.length === 1 ? "bill awaits" : "bills await"} your signature or veto.`,
                  detail: "Optional: sign, veto, or let the deadline run depending on strategy.",
                  actionLabel: "Jump to desk",
                  onAction: () =>
                    document
                      .getElementById("whitehouse-desk")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" }),
                });
              }
              const totalSeats = cabinet.data?.positions.length ?? 0;
              const vacantSeats = cabinet.data
                ? cabinet.data.positions.filter((position) => !position.member).length
                : 0;
              if (totalSeats > 0 && vacantSeats > 0) {
                advisories.push({
                  id: "whitehouse-cabinet",
                  tag: "Cabinet",
                  tone: "info",
                  summary: `${vacantSeats} of ${totalSeats} cabinet ${vacantSeats === 1 ? "seat is" : "seats are"} vacant.`,
                  detail:
                    "Fill key departments when ready, or hold seats open during negotiations.",
                  actionLabel: "View roster",
                  onAction: () =>
                    document
                      .getElementById("whitehouse-cabinet")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" }),
                });
              }
            }

            const approvalToneClass =
              approval === null
                ? "text-muted"
                : approval >= 50
                  ? "text-success"
                  : approval >= 40
                    ? "text-warning"
                    : "text-error";

            const quickActions: Array<{ tab: TabKey; label: string; hint: string }> = [
              { tab: "orders", label: "Executive orders", hint: "Issue or manage directives" },
              { tab: "address", label: "Address", hint: "Speak to the nation" },
              { tab: "endorsements", label: "Endorsements", hint: "Back party candidates" },
              { tab: "foreign", label: "Foreign affairs", hint: "Treaties & diplomacy" },
              ...(hostsSovereigntyReferendums(countryId)
                ? [{ tab: "sovereignty" as TabKey, label: "Sovereignty", hint: "Regional status" }]
                : []),
            ];

            const leaderPlaques = [
              {
                key: "president",
                office: data.president?.isActing ? "Acting President" : "President",
                note: chrome.isUs
                  ? "Elected by the Electoral College"
                  : "Directly elected head of state",
                holder: data.president,
                statusLabel: data.president
                  ? data.president.isActing
                    ? "Acting"
                    : "Elected"
                  : "Vacant",
                statusTone: data.president
                  ? data.president.isActing
                    ? ("warning" as const)
                    : ("success" as const)
                  : ("default" as const),
                statusNote: sinceChip ?? undefined,
                actions: null,
              },
              {
                key: "vice-president",
                office: "Vice President",
                note: `Presides over the ${upperChamberShort}`,
                holder: data.vicePresident,
                statusLabel: data.vicePresident
                  ? "Elected"
                  : data.vpNomination
                    ? "Congress vote"
                    : "Vacant",
                statusTone: data.vicePresident
                  ? ("success" as const)
                  : data.vpNomination
                    ? ("info" as const)
                    : ("default" as const),
                statusNote:
                  !data.vicePresident && data.vpNomination
                    ? `Nominee ${data.vpNomination.nomineeCharacterName}`
                    : undefined,
                actions: (
                  <>
                    {data.isVicePresident && (
                      <Link
                        href={`/country/${countryId.toLowerCase()}/executive/vice-president`}
                        className="whitespace-nowrap rounded-md border border-primary/40 px-2.5 py-1 text-body-sm font-medium text-primary transition-colors hover:bg-primary/10"
                      >
                        VP office
                      </Link>
                    )}
                    {data.isVicePresident && (
                      <button
                        onClick={handleResignVp}
                        disabled={resignLoading}
                        className="whitespace-nowrap rounded-md border border-error/30 px-2.5 py-1 text-body-sm font-medium text-error transition-colors hover:bg-error/10 disabled:opacity-50"
                      >
                        {resignLoading ? "Resigning..." : "Resign"}
                      </button>
                    )}
                    {/* The 25th-Amendment VP nomination is a US mechanic; other
                  presidential countries fill the VP on the elected ticket. */}
                    {chrome.isUs &&
                      data.isPresident &&
                      !data.vicePresident &&
                      !data.vpNomination && (
                        <button
                          onClick={() => {
                            setVpNominateModal(true);
                            setVpNomineeCharId("");
                            setVpNominateError("");
                          }}
                          className="whitespace-nowrap rounded-md border border-card-border px-2.5 py-1 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
                        >
                          Nominate
                        </button>
                      )}
                    {data.isPresident && data.vpNomination && (
                      <button
                        onClick={() => handleWithdrawVpNomination(data.vpNomination!.id)}
                        disabled={submitting}
                        className="whitespace-nowrap rounded-md border border-error/30 px-2.5 py-1 text-body-sm font-medium text-error transition-colors hover:bg-error/10 disabled:opacity-50"
                      >
                        Withdraw
                      </button>
                    )}
                  </>
                ),
              },
            ];

            return (
              <>
                {advisories.length > 0 && (
                  <AdvisoryStrip
                    items={advisories}
                    title="Executive signals"
                    subtitle="Optional based on your strategy"
                  />
                )}

                {/* Instruments first, then urgent action desk (bills + VP vote + requests),
                then the leadership + approval briefing split, then the full cabinet
                table and acts ledger. */}
                <ExecutiveActivitySection
                  countryId={countryId}
                  governmentType={chrome.governmentType}
                  executiveTermLimit={chrome.executiveTermLimit}
                  cabinetSource="presidential"
                  showRoster={false}
                  clock={
                    daysInOffice !== null
                      ? {
                          value: `${daysInOffice}d`,
                          subline: "in office",
                          currentTerm: data.presidentCurrentTerm ?? undefined,
                        }
                      : undefined
                  }
                  ledgerFooter={{
                    href: chrome.isUs ? "/congress?tab=bills" : legislaturePath,
                    label: `${chrome.legislatureName} page`,
                  }}
                >
                  {/* Priority Action Desk: surface bills awaiting signature and active
                  ballots above the fold instead of burying them below the cabinet. */}
                  {data.isPresident && bills.length > 0 && (
                    <section
                      id="whitehouse-desk"
                      className="scroll-mt-4 overflow-hidden rounded-xl border border-warning/40 bg-card shadow-card"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/25 bg-warning/10 px-4 py-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-warning" aria-hidden />
                            <h2 className="text-body font-semibold text-foreground">
                              Bills awaiting your signature
                            </h2>
                            <Badge color="warning" variant="tag">
                              {bills.length}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-body-sm text-muted">
                            Sign or veto before each deadline. A bill you leave unanswered becomes
                            law without your signature when its deadline passes.
                          </p>
                        </div>
                      </div>
                      <ul className="divide-y divide-card-border/60">
                        {bills.map((b) => {
                          const deadlineText =
                            b.presidentActionDeadlineOnTurn != null || b.presidentActionDeadline
                              ? deskDeadlineLabel(
                                  b.presidentActionDeadlineOnTurn != null
                                    ? clock.formatRemainingTurns(b.presidentActionDeadlineOnTurn)
                                    : clock.formatRemaining(b.presidentActionDeadline)
                                )
                              : "-";
                          return (
                            <li
                              key={b.id}
                              className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-card-muted/40 md:flex-row md:items-center md:justify-between"
                            >
                              <div className="min-w-0 flex-1">
                                <Link
                                  href={
                                    chrome.isUs
                                      ? `/congress/bills/${b.id}`
                                      : `${legislaturePath}/bills/${b.id}`
                                  }
                                  className="font-semibold text-foreground transition-colors hover:text-primary hover:underline"
                                >
                                  {b.title}
                                </Link>
                                <p className="mt-0.5 line-clamp-2 text-body-sm text-muted">
                                  {b.summary}
                                </p>
                                <p className="mt-1 text-body-sm font-medium text-warning">
                                  {deadlineText}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <button
                                  onClick={() => handleBillAction(b.id, "sign")}
                                  disabled={billActionId !== null}
                                  className="min-h-[36px] flex-1 touch-manipulation rounded-md border border-success/50 bg-success/20 px-4 py-1.5 text-body-sm font-semibold text-success transition-colors hover:bg-success/30 disabled:opacity-50 md:flex-none"
                                >
                                  Sign
                                </button>
                                <button
                                  onClick={() => setVetoModalBill(b)}
                                  disabled={billActionId !== null}
                                  className="min-h-[36px] flex-1 touch-manipulation rounded-md border border-error/50 bg-error/20 px-4 py-1.5 text-body-sm font-semibold text-error transition-colors hover:bg-error/30 disabled:opacity-50 md:flex-none"
                                >
                                  Veto
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  )}

                  {/* VP confirmation vote: the 25th Amendment needs both chambers. */}
                  {data.vpNomination && data.isSenator && (
                    <div className="flex flex-col gap-3 rounded-xl border border-info/40 bg-card px-4 py-3.5 shadow-card sm:flex-row sm:items-center sm:justify-between">
                      <div className="space-y-0.5 text-body">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge color="info" variant="tag">
                            Senate vote
                          </Badge>
                          <span className="font-semibold text-foreground">
                            {data.vpNomination.nomineeCharacterName}
                          </span>
                          <span className="text-body-sm text-muted">for Vice President</span>
                        </div>
                        <p className="font-mono text-body-sm text-muted">
                          {data.vpNomination.votesFor} for · {data.vpNomination.votesAgainst}{" "}
                          against · {data.vpNomination.votesAbstain} abstain
                        </p>
                      </div>
                      {data.vpNomination.myVote ? (
                        <p className="text-body-sm text-muted">
                          Your vote:{" "}
                          <span className="font-semibold capitalize text-foreground">
                            {data.vpNomination.myVote}
                          </span>
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {(["for", "against", "abstain"] as const).map((v) => (
                            <button
                              key={v}
                              onClick={() => handleVpVote(data.vpNomination!.id, v)}
                              disabled={vpVotingId !== null}
                              className={`rounded-md border px-3 py-1.5 text-body-sm font-semibold transition-colors disabled:opacity-50 ${
                                v === "for"
                                  ? "border-success/40 bg-success/15 text-success hover:bg-success/25"
                                  : v === "against"
                                    ? "border-error/40 bg-error/15 text-error hover:bg-error/25"
                                    : "border-card-border bg-card-elevated text-muted hover:text-foreground"
                              }`}
                            >
                              {vpVotingId ? "..." : v.charAt(0).toUpperCase() + v.slice(1)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Executive Briefing: Leadership plaques paired with Approval trend */}
                  <div className="grid gap-4 lg:grid-cols-[1.05fr_1.45fr]">
                    <section className="flex flex-col overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
                      <div className="flex items-center justify-between gap-2 border-b border-card-border bg-card-muted px-4 py-2.5">
                        <h2 className="text-body-sm font-semibold uppercase tracking-wider text-muted">
                          Executive leadership
                        </h2>
                        <Link
                          href={`/country/${countryId.toLowerCase()}/executive/cabinet`}
                          className="text-body-sm font-medium text-primary hover:underline"
                        >
                          Cabinet room →
                        </Link>
                      </div>
                      <div className="divide-y divide-card-border/70">
                        {leaderPlaques.map((item) => (
                          <div
                            key={item.key}
                            className={`flex flex-wrap items-center justify-between gap-3 border-l-2 px-4 py-3.5 ${
                              item.holder
                                ? item.holder.isActing
                                  ? "border-l-warning"
                                  : "border-l-success/70"
                                : "border-l-card-border bg-card-muted/20"
                            }`}
                          >
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                                  {item.office}
                                </span>
                                <Badge color={item.statusTone} variant="tag">
                                  {item.statusLabel}
                                </Badge>
                                {item.holder?.isNPP && (
                                  <Badge color="default" variant="tag">
                                    NPP
                                  </Badge>
                                )}
                              </div>
                              <OfficeholderPortrait
                                compact
                                holder={
                                  item.holder
                                    ? {
                                        name: item.holder.characterName,
                                        href: holderHref(item.holder),
                                        avatarUrl: item.holder.avatarUrl,
                                        borderKey: item.holder.borderKey,
                                        tintColor: item.holder.tintColor,
                                      }
                                    : null
                                }
                              />
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-10 text-body-sm text-muted">
                                {item.holder?.partyName && item.holder.partyColor && (
                                  <PartyChip
                                    partyName={item.holder.partyName}
                                    partyColor={item.holder.partyColor}
                                    partyId={item.holder.party}
                                    logoUrl={item.holder.partyLogoUrl}
                                    countryId={item.holder.countryId ?? countryId}
                                  />
                                )}
                                {item.holder?.homeState && (
                                  <Link
                                    href={regionUrl(
                                      item.holder.countryId ?? countryId,
                                      item.holder.homeState
                                    )}
                                    className="inline-flex items-center gap-1 text-muted hover:text-foreground hover:underline"
                                  >
                                    <StateFlag stateId={item.holder.homeState} size="sm" />
                                    <span>{item.holder.homeState}</span>
                                  </Link>
                                )}
                                <span>{item.statusNote ?? item.note}</span>
                              </div>
                            </div>
                            {item.actions && (
                              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                {item.actions}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                      {(data.isPresident || data.isAdmin) && (
                        <div className="mt-auto border-t border-card-border bg-card-muted/40 px-4 py-3">
                          <div className="mb-2 text-body-sm font-medium text-muted">
                            Executive desk
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {quickActions.map((action, idx) => (
                              <button
                                key={action.tab}
                                type="button"
                                onClick={() => setActiveTab(action.tab)}
                                className={`rounded-lg border border-card-border bg-card px-2.5 py-2 text-left transition-colors hover:border-primary/40 hover:bg-card-elevated ${
                                  quickActions.length % 2 === 1 && idx === quickActions.length - 1
                                    ? "col-span-2"
                                    : ""
                                }`}
                              >
                                <div className="text-body-sm font-semibold text-foreground">
                                  {action.label}
                                </div>
                                <div className="truncate text-body-sm text-muted">
                                  {action.hint}
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </section>

                    <section className="flex flex-col justify-between overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
                      <div className="flex items-start justify-between gap-3 border-b border-card-border bg-card-muted px-4 py-3">
                        <div className="min-w-0">
                          <h2 className="text-body font-semibold text-foreground">
                            Government approval history
                          </h2>
                          <p className="mt-0.5 text-body-sm text-muted">
                            National approval snapshots by turn. Public approval measure, not
                            parliamentary confidence.
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-heading font-bold">
                            {approval !== null ? (
                              <Figure
                                kind="percent"
                                value={approval}
                                digits={1}
                                className={approvalToneClass}
                              />
                            ) : (
                              <span className="text-muted">-</span>
                            )}
                          </div>
                          <Link
                            href={approvalUrl(countryId)}
                            className="text-body-sm font-medium text-primary hover:underline"
                          >
                            Breakdown →
                          </Link>
                        </div>
                      </div>
                      <div className="flex-1 p-4 sm:p-5">
                        <ApprovalChart history={approvalHistory} />
                      </div>
                    </section>
                  </div>

                  {countryId === COUNTRY_CLIENT_CONFIGS.US.id && data.isPresident && (
                    <PresidentialBillRequests canCreate />
                  )}

                  <div id="whitehouse-cabinet" className="scroll-mt-4">
                    <AdministrationTable
                      cabinet={cabinet}
                      title="Cabinet & departments"
                      headerAction={
                        chrome.isUs ? (
                          <Link
                            href={scotusUrl(countryId)}
                            className="rounded-md border border-card-border px-2.5 py-1 text-body-sm font-medium text-muted transition-colors hover:text-foreground"
                          >
                            Supreme Court
                          </Link>
                        ) : undefined
                      }
                    />
                  </div>
                </ExecutiveActivitySection>
              </>
            );
          })()}
      </div>

      <VetoMessageModal
        key={vetoModalBill?.id ?? "closed"}
        open={vetoModalBill !== null}
        billTitle={vetoModalBill?.title ?? ""}
        endpointUrl={`/api/whitehouse/bills/${vetoModalBill?.id ?? ""}/action`}
        basePayload={{ decision: "veto" }}
        onClose={() => setVetoModalBill(null)}
        onSuccess={() => {
          setVetoModalBill(null);
          showToast("Bill vetoed", "success");
          void fetchData();
        }}
      />

      {/* VP Nominate Modal */}
      {vpNominateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md rounded-xl border border-card-border bg-card p-6 mx-4 shadow-modal">
            <h3 className="text-body-lg font-semibold mb-2">Nominate vice president</h3>
            <p className="text-body text-muted mb-4">
              Under the 25th Amendment, the President nominates a VP who must be confirmed by a
              simple majority of the Senate. The vote closes after 24 hours.
            </p>
            <label htmlFor="vp-nominee-character" className="block text-body font-medium mb-2">
              Select nominee
            </label>
            <select
              id="vp-nominee-character"
              value={vpNomineeCharId}
              onChange={(e) => setVpNomineeCharId(e.target.value)}
              className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-3"
            >
              <option value="">— Select a character —</option>
              {characters.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.name} ({c.party}) — {c.homeState}
                  {c.currentOffice && " [Has office]"}
                </option>
              ))}
            </select>
            <InlineError error={vpNominateError} className="text-body-sm text-error mb-3" />
            <div className="flex justify-end gap-3">
              <button
                onClick={() => {
                  setVpNominateModal(false);
                  setVpNomineeCharId("");
                  setVpNominateError("");
                }}
                className="rounded-lg border border-card-border px-4 py-2 text-body hover:bg-card-elevated transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleNominateVp}
                disabled={submitting || !vpNomineeCharId}
                className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border transition-colors"
              >
                {submitting ? "Nominating…" : "Send to Senate"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Appoint Modal */}
      {appointModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md rounded-xl border border-card-border bg-card p-6 mx-4 shadow-modal">
            <h3 className="text-body-lg font-semibold mb-4">
              Appoint {appointModal === "president" ? "President" : "Vice president"}
            </h3>
            <p className="text-body text-muted mb-4">
              Only player characters can serve. NPPs cannot be appointed.
            </p>
            <label htmlFor="appoint-character" className="block text-body font-medium mb-2">
              Select character
            </label>
            <select
              id="appoint-character"
              value={selectedCharId}
              onChange={(e) => setSelectedCharId(e.target.value)}
              className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-4"
            >
              <option value="">— Vacate position —</option>
              {characters.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.name} ({c.party}) — {c.homeState}
                  {c.currentOffice && " [Has office]"}
                </option>
              ))}
            </select>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => {
                  setAppointModal(null);
                  setSelectedCharId("");
                }}
                className="rounded-lg border border-card-border px-4 py-2 text-body hover:bg-card-elevated transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleAppoint}
                disabled={submitting}
                className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border transition-colors"
              >
                {selectedCharId ? "Appoint" : "Vacate"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
  variant,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  /** "admin" styles the override tab as a dashed subtle pill. */
  variant?: "admin";
}) {
  if (variant === "admin") {
    return (
      <button
        onClick={onClick}
        className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-1 text-body-sm font-medium transition-colors ${
          active
            ? "border border-error/50 bg-error/15 text-error"
            : "border border-dashed border-card-border text-muted hover:border-foreground/30 hover:text-foreground"
        }`}
        aria-current={active ? "page" : undefined}
      >
        {children}
      </button>
    );
  }
  return (
    <button
      onClick={onClick}
      className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors ${
        active
          ? "border-primary text-foreground"
          : "border-transparent text-muted hover:border-card-border hover:text-foreground"
      }`}
      aria-current={active ? "page" : undefined}
    >
      {children}
    </button>
  );
}
