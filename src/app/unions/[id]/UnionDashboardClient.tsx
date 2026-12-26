"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useEffect, useState, use as usePromise } from "react";
import Link from "next/link";
import { useCurrency } from "@/contexts/CurrencyContext";
import { UNION_STRENGTH_DECAY_PER_TURN } from "@/lib/unions/unionEconomy";
import {
  ORGANIZE_SECTOR_ACTION_COST,
  sectorUnionizationGain,
} from "@/lib/unions/organizeSectorEconomy";
import { WAGE_LEVEL_MAX, WAGE_LEVEL_MIN } from "@/lib/labour/laborCost";
import { HeroImage } from "@/components/HeroImage";
import BackButton from "@/components/BackButton";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { TabRowSkeleton } from "@/components/ui/loading-skeletons";
import { UnionBrandingPanel } from "@/components/unions/UnionBrandingPanel";
import { UnionEmblem } from "@/components/unions/UnionEmblem";
import {
  UnionBargainingPanel,
  type UnionBargainingCampaign,
  type UnionBargainingEmployer,
} from "@/components/unions/UnionBargainingPanel";
import {
  UnionPensionSchemePanel,
  type UnionPensionScheme,
} from "@/components/unions/UnionPensionSchemePanel";
import { UnionDuesPanel } from "@/components/unions/UnionDuesPanel";
import { UnionServicesPanel } from "@/components/unions/UnionServicesPanel";
import { UnionFundTreasuryPanel } from "@/components/unions/UnionFundTreasuryPanel";
import { UnionCandidateEndorsementsPanel } from "@/components/unions/UnionCandidateEndorsementsPanel";
import { UnionPoliticalContributionsPanel } from "@/components/unions/UnionPoliticalContributionsPanel";
import { BASE_APPROVAL } from "@/lib/unions/unionDues";
import { normalizeServiceIds } from "@/lib/unions/unionServices";
import { buildCharacterHref, buildNppHref } from "@/lib/utils/profileUrls";
import type {
  UnionDetail,
  WorkforceSummary,
  VoteTally,
  CandidateOption,
  OrganizerRow,
  SectorRow,
  ActionableBill,
  EndorsementRow,
} from "./unionTypes";
import {
  StanceBadge,
  UndergroundOrganizePanel,
  ActionResult,
  StatCell,
  UnionAtAGlance,
  describeOrganizeBatchResult,
  describeOrganizeSectorResult,
  describeUndergroundResult,
  type OrganizeBatchResponse,
} from "./UnionPanels";
import { UnionSectorsTable } from "./UnionSectorsTable";
import type { SectorStatus } from "./unionSectorTable";
import { approvalText } from "@/lib/ui/tone";
import { countryUrl } from "@/lib/urls";

interface PageProps {
  params: Promise<{ id: string }>;
}

type Tab = "overview" | "sectors" | "finances" | "bargaining" | "leadership" | "stances";

const HERO_IMAGE_URL =
  "https://upload.wikimedia.org/wikipedia/commons/thumb/5/59/IWW_demonstration_NY_1914.jpg/1280px-IWW_demonstration_NY_1914.jpg";

/**
 * v3 Phase 8 union leadership dashboard. Laid out like the corporation page
 * (player suggestion 374): a compact masthead with the key figures, then every
 * panel behind a tab instead of one long scroll. Leadership is a rolling
 * contest (CEO-style) on its own tab, not a one-shot election that locks.
 */
export interface InitialUnionPayload {
  union?: UnionDetail | null;
  membershipStrength?: number;
  candidateEndorsements?: UnionDetail["candidateEndorsements"];
  endorsableElections?: UnionDetail["endorsableElections"];
  sectors?: SectorRow[];
  workforce?: WorkforceSummary | null;
  endorsements?: EndorsementRow[];
  actionableBills?: ActionableBill[];
  employerOptions?: UnionBargainingEmployer[];
  bargainingCampaigns?: UnionBargainingCampaign[];
  pensionScheme?: UnionPensionScheme | null;
}

export default function UnionDashboardClient(props: {
  params?: Promise<{ id: string }>;
  id?: string;
  initialUnionData?: InitialUnionPayload | null;
  initialNotFound?: boolean;
}) {
  if (props.id) {
    return (
      <UnionDashboard
        key={props.id}
        id={props.id}
        initialUnionData={props.initialUnionData ?? null}
        initialNotFound={props.initialNotFound ?? false}
      />
    );
  }
  return <UnionDashboardFromParams {...props} params={props.params!} />;
}

function UnionDashboardFromParams({
  params,
  initialUnionData = null,
  initialNotFound = false,
}: PageProps & {
  initialUnionData?: InitialUnionPayload | null;
  initialNotFound?: boolean;
}) {
  const { id } = usePromise(params);
  return (
    <UnionDashboard
      key={id}
      id={id}
      initialUnionData={initialUnionData}
      initialNotFound={initialNotFound}
    />
  );
}

function buildInitialUnion(data: InitialUnionPayload | null): UnionDetail | null {
  if (!data?.union) return null;
  return {
    ...data.union,
    membershipStrength: data.membershipStrength,
    candidateEndorsements: data.candidateEndorsements ?? [],
    endorsableElections: data.endorsableElections ?? [],
  };
}

function UnionDashboard({
  id,
  initialUnionData,
  initialNotFound,
}: {
  id: string;
  initialUnionData: InitialUnionPayload | null;
  initialNotFound: boolean;
}) {
  const { formatAmount } = useCurrency();
  const [union, setUnion] = useState<UnionDetail | null>(() => buildInitialUnion(initialUnionData));
  const [sectors, setSectors] = useState<SectorRow[]>(() => initialUnionData?.sectors ?? []);
  const [workforce, setWorkforce] = useState<WorkforceSummary | null>(
    () => initialUnionData?.workforce ?? null
  );
  const [endorsements, setEndorsements] = useState<EndorsementRow[]>(
    () => initialUnionData?.endorsements ?? []
  );
  const [isLeader, setIsLeader] = useState(false);
  const [myCharacterId, setMyCharacterId] = useState<string | null>(null);
  const [voteTallies, setVoteTallies] = useState<VoteTally[]>([]);
  const [candidates, setCandidates] = useState<CandidateOption[]>([]);
  const [myVote, setMyVote] = useState<string | null>(null);
  const [canVote, setCanVote] = useState(false);
  const [organizerCount, setOrganizerCount] = useState(0);
  const [organizers, setOrganizers] = useState<OrganizerRow[]>([]);
  const [leader, setLeader] = useState<CandidateOption | null>(null);
  const [candidateDraft, setCandidateDraft] = useState("");
  const [loading, setLoading] = useState(!initialUnionData && !initialNotFound);
  // Distinguish a real load failure (network error, or a disabled feature, a
  // 403) from a genuine 404, instead of rendering "Union not found" for both.
  const [loadError, setLoadError] = useState<string | null>(null);
  /** A side fetch failed while the union itself loaded. Shown as a banner, not a dead end. */
  const [partialError, setPartialError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(initialNotFound);
  // Result of the last action. A failed action used to render as muted grey
  // body text, which reads as "the button did nothing" rather than "you
  // cannot afford this".
  const [actionResult, setActionResult] = useState<{ ok: boolean; text: string } | null>(null);
  // The organize panel keeps its own result. It sits above the leader and
  // election panels and is open to everyone, so a shared slot would report a
  // failed vote inside the organize card and vice versa.
  const [organizeResult, setOrganizeResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [selectedStanceBillIds, setSelectedStanceBillIds] = useState<string[]>([]);
  /** Action points in hand, for the affordability hint on organize drives. */
  const [myActions, setMyActions] = useState<number | null>(null);
  const [myVotingPower, setMyVotingPower] = useState(0);
  const [actionPending, setActionPending] = useState(false);
  const [actionableBills, setActionableBills] = useState<ActionableBill[]>(
    () => initialUnionData?.actionableBills ?? []
  );
  const [employerOptions, setEmployerOptions] = useState<UnionBargainingEmployer[]>(
    () => initialUnionData?.employerOptions ?? []
  );
  const [bargainingCampaigns, setBargainingCampaigns] = useState<UnionBargainingCampaign[]>(
    () => initialUnionData?.bargainingCampaigns ?? []
  );
  // A8: null when the union has never bargained a pension, which is the honest
  // record that it never won one rather than a scheme with no money in it.
  const [pensionScheme, setPensionScheme] = useState<UnionPensionScheme | null>(
    () => initialUnionData?.pensionScheme ?? null
  );
  // Draft wage claim, as typed. Kept as a string so the field can be emptied
  // while editing without snapping back to the last committed number.
  const [wageDemandDraft, setWageDemandDraft] = useState(() =>
    initialUnionData?.union?.demandedWageLevel == null
      ? ""
      : String(initialUnionData.union.demandedWageLevel)
  );
  const [tab, setTab] = useState<Tab>("overview");
  // Status the Sectors tab opens filtered to, when the Overview links there.
  const [sectorStatusFilter, setSectorStatusFilter] = useState<SectorStatus | "">("");

  async function loadData(initial = false, seededUnion: InitialUnionPayload | null = null) {
    try {
      const [unionRes, meRes, voteRes] = await Promise.all([
        seededUnion ? Promise.resolve(null) : fetch(`/api/unions/${id}`),
        fetch("/api/character/me"),
        fetch(`/api/unions/${id}/leader/vote`),
      ]);
      const unionOk = seededUnion !== null || Boolean(unionRes?.ok);
      const unionData = seededUnion ?? (unionRes ? await unionRes.json() : {});
      setLoadError(null);
      setNotFound(false);
      if (!seededUnion && unionRes?.ok) {
        setUnion(
          unionData.union
            ? {
                ...unionData.union,
                membershipStrength: unionData.membershipStrength,
                candidateEndorsements: unionData.candidateEndorsements ?? [],
                endorsableElections: unionData.endorsableElections ?? [],
              }
            : null
        );
        setWageDemandDraft(
          unionData.union?.demandedWageLevel == null
            ? ""
            : String(unionData.union.demandedWageLevel)
        );
        setSectors(unionData.sectors ?? []);
        setWorkforce(unionData.workforce ?? null);
        setEndorsements(unionData.endorsements ?? []);
        setActionableBills(unionData.actionableBills ?? []);
        setEmployerOptions(unionData.employerOptions ?? []);
        setBargainingCampaigns(unionData.bargainingCampaigns ?? []);
        setPensionScheme(unionData.pensionScheme ?? null);
      } else if (!seededUnion && unionRes?.status === 404 && initial) {
        setNotFound(true);
      } else if (!seededUnion) {
        setLoadError(apiErrorText(unionData, "Failed to load union."));
      }
      // A failed /me or vote fetch used to render silently as "you are not the
      // leader and have no banked strength", which is indistinguishable from
      // the real thing: a leader hitting a transient 500 watched their own
      // Leader Actions panel vanish with no explanation. 401 is excluded
      // because a signed-out visitor reading a union page is not an error.
      // Non-fatal: the union itself loaded, so this is a banner over real
      // content rather than `loadError`, which replaces the whole page.
      if (!meRes.ok && meRes.status !== 401) {
        setPartialError("Could not load your character, so your own actions are hidden.");
      } else if (!voteRes.ok && voteRes.status !== 401) {
        setPartialError("Could not load the leadership vote, so your voting power is hidden.");
      } else {
        setPartialError(null);
      }
      if (meRes.ok) {
        const meData = await meRes.json();
        const charId = meData.character?.id ?? meData.character?._id ?? null;
        setMyCharacterId(charId);
        // `Union.ownerId` is the source of truth for leadership;
        // `Character.unionLeaderOf` is only its denormalized cache. Keying off
        // the cache hid the whole Leader actions panel, including the Resign
        // leadership control, from a real head whenever the two had drifted
        // apart (a crashed claim, a stale write from a previous world). Fall
        // back to the cache only when the union read itself failed, so a
        // transient error does not also hide the panel.
        const unionOwnerId = unionOk ? (unionData.union?.ownerId ?? null) : null;
        setIsLeader(
          unionOk
            ? Boolean(
                charId &&
                unionOwnerId &&
                unionData.union?.ownerType !== "npp" &&
                String(unionOwnerId) === String(charId)
              )
            : meData.character?.unionLeaderOf === id
        );
        setMyActions(
          typeof meData.character?.actions === "number" ? meData.character.actions : null
        );
      }
      if (voteRes.ok) {
        const voteData = await voteRes.json();
        setVoteTallies(voteData.tallies ?? []);
        setMyVote(voteData.myVote ?? null);
        setCandidates(voteData.candidates ?? []);
        setCandidateDraft(voteData.myVote ?? "");
        setCanVote(voteData.canVote ?? false);
        setOrganizerCount(voteData.organizerCount ?? 0);
        setMyVotingPower(voteData.myVotingPower ?? 0);
        setOrganizers(voteData.organizers ?? []);
        setLeader(voteData.leader ?? null);
      }
    } catch {
      setLoadError("Network error loading union.");
    } finally {
      setLoading(false);
    }
  }

  function shopName(sectorId: string): string {
    const row = sectors.find((s) => s.sectorId === sectorId);
    return row ? `${row.corporationName} (${row.stateId})` : "the shop";
  }

  /** Runs drives on several shops in one request; resolves to the ids that landed. */
  async function runOrganizeBatch(sectorIds: string[]): Promise<string[]> {
    setActionPending(true);
    setActionResult(null);
    try {
      const res = await fetch(`/api/unions/${id}/organize-sectors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sectorIds }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionResult({ ok: false, text: apiErrorText(data, "The drives failed.") });
        return [];
      }
      const batch = data as OrganizeBatchResponse;
      setActionResult(describeOrganizeBatchResult(batch, shopName));
      await loadData();
      return batch.results.filter((r) => r.ok).map((r) => r.sectorId);
    } catch {
      setActionResult({
        ok: false,
        text: "Network error. Reload the page to see which drives ran.",
      });
      return [];
    } finally {
      setActionPending(false);
    }
  }

  /** Runs the open organize drive several times in one request. */
  async function runOrganizeDrives(times: number) {
    setActionPending(true);
    setOrganizeResult(null);
    try {
      const res = await fetch(`/api/unions/${id}/organize-batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ times }),
      });
      const data = await res.json();
      if (!res.ok) {
        setOrganizeResult({ ok: false, text: apiErrorText(data, "The drives failed.") });
        return;
      }
      const stopped = data.stoppedBy ? ` Stopped: ${data.stoppedBy}` : "";
      setOrganizeResult({
        ok: true,
        text:
          `Ran ${data.completed} ${data.completed === 1 ? "drive" : "drives"}, spending ` +
          `${data.actionsSpent} action points. Union strength is now ${Math.round(data.strength)}.` +
          stopped,
      });
      await loadData();
    } catch {
      setOrganizeResult({
        ok: false,
        text: "Network error. Reload the page to see which drives ran.",
      });
    } finally {
      setActionPending(false);
    }
  }

  /** Records one stance on every selected active bill. */
  async function runStanceBatch(stance: "endorse" | "oppose") {
    if (selectedStanceBillIds.length === 0) return;
    setActionPending(true);
    setActionResult(null);
    try {
      const res = await fetch(`/api/unions/${id}/endorse-batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: selectedStanceBillIds.map((billId) => ({ billId, stance })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionResult({ ok: false, text: apiErrorText(data, "No stance was recorded.") });
        return;
      }
      setActionResult({
        ok: true,
        text: `Recorded ${stance} on ${data.completed} ${data.completed === 1 ? "bill" : "bills"}.`,
      });
      setSelectedStanceBillIds([]);
      await loadData();
    } catch {
      setActionResult({
        ok: false,
        text: "Network error. Reload the page to see which stances landed.",
      });
    } finally {
      setActionPending(false);
    }
  }

  useEffect(() => {
    if (initialNotFound) return;
    loadData(true, initialUnionData);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function runAction(path: string, body?: unknown) {
    // Only the open drives report into the Organize panel. A targeted sector
    // drive reports under the sectors table it was run from.
    const setResult =
      path === "organize" || path === "organize-underground" ? setOrganizeResult : setActionResult;
    setActionPending(true);
    setResult(null);
    try {
      const res = await fetch(`/api/unions/${id}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json();
      // Underground drives report what the cell won and how hot it runs, so
      // the player learns the quiet/mass tradeoff by observation.
      if (res.ok && path === "organize-underground") {
        setResult({ ok: true, text: describeUndergroundResult(data) });
      } else if (res.ok && path === "organize-sector") {
        setResult(
          describeOrganizeSectorResult(data, shopName((body as { sectorId: string }).sectorId))
        );
      } else {
        setResult({
          ok: res.ok,
          text: res.ok ? "Done." : apiErrorText(data, "Action failed"),
        });
      }
      if (res.ok) await loadData();
    } catch {
      setResult({ ok: false, text: "Network error. Nothing was spent." });
    } finally {
      setActionPending(false);
    }
  }

  // Every union command 403s while the country's ban holds, so the page has to
  // say so up front rather than letting the player spend a click to find out.
  const suspended = union?.suspended === true;
  // Real headcount. Prefers the union's own persisted figure (what dues math
  // actually uses); falls back to the live sector recompute so the page still
  // reads correctly against a route that hasn't shipped `members` yet.
  const members = union?.members ?? workforce?.unionizedWorkers ?? 0;
  // Absent on documents written before dues v1, which reads as the same
  // default the server uses (`BASE_APPROVAL`), not zero.
  const approval = union?.approval ?? BASE_APPROVAL;
  const duesPerWorkerAnnual = union?.duesPerWorkerAnnual ?? 0;
  const activeServices = normalizeServiceIds(union?.activeServices);
  const politicalContributionPct = union?.politicalContributionPct ?? 0;
  const annualWage = union?.annualWage ?? 0;
  // Organize drives are paid in action points, so an empty action bar is the
  // single most common reason the button appears to do nothing.
  const organizeActionCost = union?.organizeActionCost ?? 0;
  const cannotAffordOrganize = myActions != null && myActions < organizeActionCost;
  // Presentation-only hint. The server is still the authority on the range;
  // this just stops a player burning a click to be told the same thing.
  const wageDemandNumber = Number(wageDemandDraft);
  const wageDemandOutOfRange =
    wageDemandDraft.trim() !== "" &&
    Number.isFinite(wageDemandNumber) &&
    (wageDemandNumber < WAGE_LEVEL_MIN || wageDemandNumber > WAGE_LEVEL_MAX);
  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Hero card + stats strip */}
        <header className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
          <div className="flex h-[120px] w-full flex-col justify-between bg-card-elevated px-5 py-4 sm:h-[140px] sm:px-6 sm:py-5">
            <Skeleton className="h-8 w-8 rounded-lg" />
            <div className="space-y-2">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-7 w-64 sm:h-9" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-px border-t border-card-border bg-card-border sm:grid-cols-3 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex min-w-0 flex-col gap-1.5 bg-card px-5 py-3">
                <Skeleton className="h-2.5 w-20" />
                <Skeleton className="h-5 w-16" />
              </div>
            ))}
          </div>
        </header>

        {/* Tabs + sector table */}
        <section className="space-y-6">
          <TabRowSkeleton count={6} />
          <div className="overflow-hidden rounded-xl border border-card-border bg-card">
            <div className="border-b border-card-border bg-card-elevated px-4 py-3">
              <Skeleton className="h-3 w-48" />
            </div>
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-4 border-b border-card-border px-4 py-3 last:border-0"
              >
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-4 w-24" />
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }
  if (loadError && !union) {
    return (
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <EmptyState title="Couldn't load this union" description={loadError} />
      </div>
    );
  }
  if (notFound || !union) {
    return (
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <EmptyState
          title="Union not found"
          description="This union doesn't exist or is no longer available."
          actionLabel="All unions"
          actionHref="/unions"
        />
      </div>
    );
  }

  const actionableBillIds = new Set(actionableBills.map((bill) => bill.billId));
  const historicalEndorsements = endorsements.filter(
    (endorsement) => !actionableBillIds.has(endorsement.billId)
  );
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: "overview", label: "Overview" },
    { key: "sectors", label: "Sectors", count: sectors.length },
    { key: "finances", label: "Dues & services" },
    {
      key: "bargaining",
      label: "Bargaining",
      count: bargainingCampaigns.filter(
        (campaign) => campaign.status === "negotiating" || campaign.status === "dispute"
      ).length,
    },
    { key: "leadership", label: "Leadership", count: organizers.length },
    {
      key: "stances",
      label: "Legislative stances",
      count: new Set([
        ...actionableBills.map((bill) => bill.billId),
        ...endorsements.map((e) => e.billId),
      ]).size,
    },
  ];

  const organizeSectorActionCost = union.organizeSectorActionCost ?? ORGANIZE_SECTOR_ACTION_COST;
  const organizeSectorGain = sectorUnionizationGain(approval);

  const presidentHref = leader
    ? leader.isNPP
      ? buildNppHref({
          sequentialId: leader.sequentialId ?? undefined,
          _id: leader.characterId,
        })
      : buildCharacterHref({
          sequentialId: leader.sequentialId ?? undefined,
          _id: leader.characterId,
        })
    : null;

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Hero Card + Stats Strip */}
      <header className="relative overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
        <div className="relative h-[120px] w-full sm:h-[140px]">
          <HeroImage
            src={HERO_IMAGE_URL}
            alt="Labour union demonstration"
            fill
            className="object-cover"
            style={{ objectPosition: "center 35%" }}
            priority
          />
          <div
            className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent"
            aria-hidden
          />

          <div className="absolute inset-0 flex flex-col justify-between px-5 sm:px-6 py-4 sm:py-5">
            <div className="flex items-center justify-between gap-2">
              <BackButton iconOnly fallbackLabel="All unions" fallbackHref="/unions" />
              {isLeader && (
                <span className="rounded-full border border-white/30 bg-black/60 px-3 py-1 text-body-sm font-bold text-white">
                  You lead this union
                </span>
              )}
            </div>

            <div className="flex items-end justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                <UnionEmblem
                  name={union.name}
                  logoUrl={union.logoUrl}
                  sectorType={union.sectorType}
                  size="lg"
                  className="shadow-lg ring-2 ring-white/40"
                />
                <div className="min-w-0">
                  <p className="mb-1 flex flex-wrap items-center gap-2 text-body-sm text-white/80 drop-shadow">
                    <Link
                      href={countryUrl(union.countryId)}
                      className="inline-flex items-center gap-1.5 font-medium text-white hover:underline"
                    >
                      <CountryFlag country={union.countryId} size="sm" />
                      <span>{union.countryName}</span>
                    </Link>
                    <span>·</span>
                    <span>{union.sectorLabel}</span>
                  </p>
                  <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-display">
                    {union.name}
                  </h1>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Stats strip */}
        <div className="grid grid-cols-2 gap-px border-t border-card-border bg-card-border sm:grid-cols-3 lg:grid-cols-6">
          <div className="flex min-w-0 flex-col gap-0.5 bg-card px-4 py-3 sm:px-5">
            <span className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
              President
            </span>
            {presidentHref && leader ? (
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                <Link
                  href={presidentHref}
                  className="flex min-w-0 items-center gap-2 text-primary hover:opacity-80"
                >
                  <span aria-hidden="true" className="inline-flex shrink-0">
                    <Avatar
                      url={leader.avatarUrl}
                      name={leader.name}
                      size="h-6 w-6"
                      borderKey={leader.borderKey}
                      tintColor={leader.tintColor}
                    />
                  </span>
                  <span className="truncate text-body font-bold">{leader.name}</span>
                </Link>
                {leader.isNPP && (
                  <span className="shrink-0 rounded bg-card-elevated px-1 py-0.5 text-body-sm font-medium uppercase leading-none text-muted">
                    NPP
                  </span>
                )}
              </div>
            ) : (
              <span className="mt-0.5 text-body-lg font-bold text-warning">Vacant</span>
            )}
            {isLeader && <span className="text-body-sm text-muted">(you)</span>}
          </div>
          <StatCell
            label="Members"
            value={members.toLocaleString("en-US")}
            sub={
              workforce
                ? {
                    label: `${Math.round(workforce.density * 100)}% of workforce`,
                    toneClass: "text-muted",
                  }
                : undefined
            }
            hint="Real headcount: workers across this union's sectors, weighted by how unionized each one is. This is what dues are charged against."
          />
          <StatCell
            label="Approval"
            value={`${Math.round(approval)}%`}
            sub={{
              label: approval >= 50 ? "Members are satisfied" : "Members are unhappy",
              toneClass: approvalText(approval, 30),
            }}
            hint="How the membership rates the bargain, 0-100. Dues push it down, running services pushes it up. It anchors whether the union grows into new shops or bleeds density."
          />
          <StatCell
            label="Treasury"
            value={formatAmount(union.treasury)}
            hint="The union's war chest. Dues flow in each turn based on how organized it is; recruitment drives and strikes are paid out of it."
          />
          <StatCell
            label="Open campaigns"
            value={String(
              bargainingCampaigns.filter(
                (campaign) => campaign.status === "negotiating" || campaign.status === "dispute"
              ).length
            )}
            hint="Live bargaining campaigns against employers in this industry."
          />
          <StatCell
            label="Strength"
            value={String(Math.round(union.strength))}
            hint="Banked organizing muscle. Gates the leadership contest and weights every ballot."
          />
        </div>
      </header>

      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-warning/30 bg-warning/10 p-4 text-body text-warning"
        >
          Couldn&apos;t refresh this union. {loadError} Showing previously loaded data. Reload the
          page to try again.
        </div>
      )}

      {partialError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 p-4"
        >
          <span aria-hidden className="mt-0.5 text-warning">
            !
          </span>
          <p className="min-w-0 text-body text-warning">
            {partialError} Reload the page to try again.
          </p>
        </div>
      )}

      {suspended && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-error/30 bg-error/10 p-4"
        >
          <span aria-hidden className="mt-0.5 text-error">
            ⚠
          </span>
          <div className="min-w-0 text-body">
            <p className="font-semibold text-error">
              Unions are banned under current law in {union.countryName}.
            </p>
            <p className="mt-0.5 text-body-sm text-muted">
              This union is suspended: leadership, treasury, and membership are frozen, not lost,
              until the ban is repealed by legislation. Legal drives, dues, and strikes are frozen
              and open unionization is declining while the ban holds, but cells can still organize
              underground below.
            </p>
          </div>
        </div>
      )}

      {union.pendingLeaderCharacterId &&
        myCharacterId === union.pendingLeaderCharacterId &&
        !isLeader && (
          <section className="space-y-3 rounded-xl border border-primary/30 bg-primary/10 p-5">
            <p className="text-body font-medium">
              Organizers have voted you the top choice for president. Accept to take the seat
              {union.ownerId ? " from the current holder" : ""}.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={actionPending || suspended}
                onClick={() => runAction("leader/accept")}
                className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
              >
                Accept presidency
              </button>
              <button
                type="button"
                disabled={actionPending || suspended}
                onClick={() => runAction("leader/decline")}
                className="rounded-lg border border-card-border px-4 py-2 text-body font-medium transition-colors hover:bg-card-elevated disabled:opacity-50"
              >
                Decline
              </button>
            </div>
            <ActionResult result={actionResult} />
          </section>
        )}

      {/* Hairline underline tabs flush on border-b border-card-border */}
      <section className="space-y-6">
        <div className="border-b border-card-border">
          <nav className="flex items-center gap-1 overflow-x-auto" aria-label="Tabs">
            {tabs.map((t) => {
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    if (t.key === "sectors") setSectorStatusFilter("");
                    setTab(t.key);
                  }}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-body-sm font-medium transition-colors ${
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                  }`}
                >
                  <span>{t.label}</span>
                  {t.count != null && (
                    <span
                      className={`font-mono text-body-sm tabular-nums ${
                        active ? "text-primary" : "text-muted"
                      }`}
                    >
                      {t.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {tab === "overview" && (
          <div className="space-y-6">
            {/* Open to everyone, led or not: the rank-and-file loop. Under a ban the
          legal loop is fully off and cells organize underground instead. */}
            {suspended && union.underground ? (
              <UndergroundOrganizePanel
                countryName={union.countryName}
                underground={union.underground}
                currentTurn={union.currentTurn}
                myActions={myActions}
                actionPending={actionPending}
                result={organizeResult}
                onDrive={(mode) => runAction("organize-underground", { mode })}
              />
            ) : suspended ? (
              <section className="rounded-xl border border-card-border bg-card p-5 text-body text-muted">
                Underground cell details are available to characters in {union.countryName}. Legal
                organizing remains suspended while the ban holds.
              </section>
            ) : (
              <section className="space-y-4 rounded-xl border border-card-border bg-card p-5 shadow-card">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                    Organize
                  </h2>
                  <span className="font-mono text-body-sm tabular-nums text-muted">
                    {Math.round(union.strength)} / {union.leadershipElectionMinStrength} contest
                    threshold
                  </span>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-card-border/70">
                  <div
                    className={`h-full rounded-full transition-all ${
                      union.strength >= union.leadershipElectionMinStrength
                        ? "bg-success"
                        : "bg-primary"
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (union.strength / Math.max(union.leadershipElectionMinStrength, 1)) * 100
                        )
                      )}%`,
                    }}
                  />
                </div>

                <p className="text-body text-muted">
                  Anyone in {union.countryName} can organize this union. Every drive adds{" "}
                  {union.organizeStrengthGain} strength to the union and the same amount to your own
                  banked total, which is your vote weight in the leadership contest. Strength decays{" "}
                  {(UNION_STRENGTH_DECAY_PER_TURN * 100).toFixed(1)}% a turn, so a union nobody
                  works at loses its power, and so does an organizer who stops showing up.
                </p>

                <div className="flex flex-wrap gap-4 text-body">
                  <div>
                    <span className="text-muted">Union strength:</span>{" "}
                    <span className="font-semibold tabular-nums">{Math.round(union.strength)}</span>
                  </div>
                  <div>
                    <span className="text-muted">Organizers:</span>{" "}
                    <span className="font-semibold tabular-nums">{organizerCount}</span>
                  </div>
                  <div>
                    <span className="text-muted">Your voting power:</span>{" "}
                    <span className="font-semibold tabular-nums">{Math.round(myVotingPower)}</span>
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={actionPending || suspended || cannotAffordOrganize}
                      onClick={() => runAction("organize")}
                      className="w-fit rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
                    >
                      Run organize drive
                    </button>
                    {[5, 10].map((times) => (
                      <button
                        key={times}
                        type="button"
                        disabled={
                          actionPending ||
                          suspended ||
                          (myActions != null && myActions < organizeActionCost * times)
                        }
                        onClick={() => void runOrganizeDrives(times)}
                        className="w-fit rounded-lg border border-card-border px-3 py-2 text-body font-semibold transition-colors hover:bg-card-elevated disabled:opacity-50"
                      >
                        Run ×{times}
                      </button>
                    ))}
                  </div>
                  <span className="text-body-sm text-muted">
                    Costs {organizeActionCost} action points each
                    {myActions != null && ` · you have ${myActions}`}
                  </span>
                  {cannotAffordOrganize && (
                    <span className="text-body-sm font-medium text-error">
                      Not enough action points. They refresh each turn.
                    </span>
                  )}
                </div>

                <ActionResult result={organizeResult} />
              </section>
            )}

            {/* Leader Actions */}
            {isLeader && (
              <section className="space-y-4 rounded-xl border border-card-border bg-card p-5 shadow-card">
                <div className="flex items-center gap-3">
                  <h2 className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                    Leader actions
                  </h2>
                  <div className="h-px flex-1 bg-card-border" />
                </div>

                <UnionBrandingPanel
                  unionId={id}
                  name={union.name}
                  disabled={suspended}
                  onUpdated={() => void loadData()}
                />

                {/* The recruitment drive that used to live here is retired. It only
              ever raised `membershipPressure`, which no longer exists: members
              are now counted from the workers in the sectors this union
              actually represents. Growing the union means organizing a
              specific sector, which happens on that sector's own page. */}
                <p className="text-body-sm text-muted">
                  To grow this union, open the{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setSectorStatusFilter("");
                      setTab("sectors");
                    }}
                    className="font-medium text-primary hover:underline"
                  >
                    Sectors tab
                  </button>{" "}
                  and organize a local, or tick several and run them together. A drive costs
                  treasury plus one action and raises that shop&apos;s unionization. Cost scales
                  with the shop&apos;s size, or with how unionized it already is if you hold it. If
                  a rival holds it, it is a raid.
                </p>

                {/* Public wage claim: a pressure signal, not a contract. It shows up
              as the per-local gap column on the Sectors tab and as a callout on the CEO's
              own wage panel, and does nothing else. */}
                <div className="space-y-2 border-t border-card-border pt-3">
                  <p className="text-body-sm font-medium text-muted">Public wage claim</p>
                  <p className="text-body-sm text-muted">
                    The wage level this union says the industry should pay. Employers see it on
                    their own wage panel and every local&apos;s shortfall is listed on the Sectors
                    tab. It binds nobody: to make an employer actually pay it, open a bargaining
                    campaign.
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-body-sm font-medium text-muted">Wage level</span>
                      <input
                        type="number"
                        step={0.05}
                        min={WAGE_LEVEL_MIN}
                        max={WAGE_LEVEL_MAX}
                        value={wageDemandDraft}
                        onChange={(e) => setWageDemandDraft(e.target.value)}
                        placeholder="1.15"
                        className="w-32 rounded-lg border border-card-border bg-background px-3 py-2 text-body-sm"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={
                        actionPending ||
                        suspended ||
                        !Number.isFinite(Number(wageDemandDraft)) ||
                        wageDemandDraft.trim() === ""
                      }
                      onClick={() =>
                        runAction("demand-wage", { demandedWageLevel: Number(wageDemandDraft) })
                      }
                      className="rounded-lg bg-primary px-3 py-2 text-body-sm font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
                    >
                      Set demand
                    </button>
                    {union.demandedWageLevel != null && (
                      <button
                        type="button"
                        disabled={actionPending || suspended}
                        onClick={() => runAction("demand-wage", { demandedWageLevel: null })}
                        className="rounded-lg border border-card-border px-3 py-2 text-body-sm font-medium transition-colors hover:bg-card-elevated disabled:opacity-50"
                      >
                        Withdraw demand
                      </button>
                    )}
                  </div>
                  {wageDemandOutOfRange && (
                    <p className="text-body-sm font-medium text-warning">
                      Claims are accepted between {WAGE_LEVEL_MIN.toFixed(2)}× and{" "}
                      {WAGE_LEVEL_MAX.toFixed(2)}×.
                    </p>
                  )}
                  <p className="text-body-sm text-muted">
                    {union.demandedWageLevel == null
                      ? "This union has no standing wage claim."
                      : `Standing claim: ${union.demandedWageLevel.toFixed(2)}× the industry baseline wage.`}
                  </p>
                </div>

                <ActionResult result={actionResult} />

                <div className="border-t border-card-border pt-3">
                  <button
                    type="button"
                    disabled={actionPending || suspended}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Resign leadership of this union? Treasury and membership are preserved."
                        )
                      ) {
                        runAction("resign");
                      }
                    }}
                    className="text-body-sm font-medium text-muted transition-colors hover:text-error disabled:opacity-50"
                  >
                    Resign leadership
                  </button>
                </div>
              </section>
            )}

            <UnionAtAGlance
              unionId={union.id}
              sectors={sectors}
              demandedWageLevel={union.demandedWageLevel}
              onOpenSectors={(status) => {
                setSectorStatusFilter(status);
                setTab("sectors");
              }}
            />
          </div>
        )}

        {tab === "finances" && (
          <>
            {/* Dues, services and political contributions: the head's levers over
          the union's finances and approval. Everyone sees the current values;
          only the head can move them. */}
            <section className="space-y-5 rounded-xl border border-card-border bg-card p-5 shadow-card">
              <div className="flex items-center gap-3">
                <h2 className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                  Dues, services &amp; politics
                </h2>
                <div className="h-px flex-1 bg-card-border" />
              </div>
              <UnionDuesPanel
                unionId={id}
                countryId={union.countryId}
                members={members}
                duesPerWorkerAnnual={duesPerWorkerAnnual}
                annualWage={annualWage}
                activeServices={activeServices}
                politicalContributionPct={politicalContributionPct}
                isHead={isLeader}
                suspended={suspended}
                onSaved={loadData}
              />
              <UnionFundTreasuryPanel
                unionId={id}
                countryId={union.countryId}
                treasury={union.treasury}
                isHead={isLeader}
                suspended={suspended}
                onFunded={loadData}
              />
              <UnionServicesPanel
                unionId={id}
                countryId={union.countryId}
                members={members}
                annualWage={annualWage}
                treasury={union.treasury}
                duesPerWorkerAnnual={duesPerWorkerAnnual}
                activeServices={activeServices}
                paidServices={union.paidServices ?? []}
                approval={union.approval}
                politicalContributionPct={politicalContributionPct}
                isHead={isLeader}
                suspended={suspended}
                onSaved={loadData}
              />
              <UnionPoliticalContributionsPanel
                unionId={id}
                countryId={union.countryId}
                members={members}
                duesPerWorkerAnnual={duesPerWorkerAnnual}
                annualWage={annualWage}
                activeServices={activeServices}
                politicalContributionPct={politicalContributionPct}
                myInfluencePct={
                  organizers.find((organizer) => organizer.characterId === myCharacterId)
                    ?.influencePct ?? 0
                }
                isHead={isLeader}
                suspended={suspended}
                onSaved={loadData}
              />
            </section>
          </>
        )}

        {tab === "leadership" && (
          <div className="space-y-6 rounded-xl border border-card-border bg-card p-5 shadow-card">
            <div className="space-y-2">
              <h2 className="text-body font-semibold text-foreground">Leadership contest</h2>
              <p className="text-body text-muted">
                Like a corporation CEO race: organizers vote continuously, weighted by banked
                strength. Whoever leads the tally can accept the presidency
                {union.ownerId ? " and displace the current holder" : ""}. Ties keep the sitting
                player president.
              </p>
              <div className="flex flex-wrap gap-4 text-body">
                <div>
                  <span className="text-muted">Strength:</span>{" "}
                  <span className="font-semibold tabular-nums">
                    {Math.round(union.strength)} / {union.leadershipElectionMinStrength}
                  </span>
                </div>
                {union.ownerId && leader && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted">Sitting:</span>
                    {presidentHref ? (
                      <Link
                        href={presidentHref}
                        className="inline-flex items-center gap-1.5 font-semibold text-primary hover:opacity-80"
                      >
                        <Avatar
                          url={leader.avatarUrl}
                          name={leader.name}
                          size="h-5 w-5"
                          initialClassName="text-body-sm"
                          borderKey={leader.borderKey}
                          tintColor={leader.tintColor}
                        />
                        <span>{leader.name}</span>
                      </Link>
                    ) : (
                      <span className="font-semibold">{leader.name}</span>
                    )}
                    {leader.isNPP && <span className="text-body-sm text-muted">(NPP)</span>}
                  </div>
                )}
              </div>
            </div>

            {!union.electionOpen ? (
              <p className="text-body text-muted">
                Organize this union to {union.leadershipElectionMinStrength} strength to open the
                contest.
              </p>
            ) : (
              <div className="space-y-3">
                <p className="text-body font-medium text-foreground">
                  Contest open. Cast or change your vote anytime.
                </p>
                {voteTallies.length > 0 ? (
                  <ul className="space-y-1 text-body">
                    {voteTallies.map((t) => (
                      <li key={t.characterId} className="flex justify-between gap-4">
                        <span>{t.name}</span>
                        <span className="font-mono tabular-nums">
                          {Math.round(t.votes)} strength
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-body text-muted">No votes cast yet.</p>
                )}
                {canVote && (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-body-sm font-medium text-muted">Candidate</span>
                      <select
                        value={candidateDraft}
                        onChange={(e) => setCandidateDraft(e.target.value)}
                        className="w-64 rounded-lg border border-card-border bg-background px-3 py-2 text-body-sm"
                      >
                        <option value="">Choose a candidate</option>
                        {candidates.map((candidate) => (
                          <option key={candidate.characterId} value={candidate.characterId}>
                            {candidate.name}
                            {candidate.sequentialId != null ? ` #${candidate.sequentialId}` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={actionPending || suspended || !candidateDraft}
                      onClick={() =>
                        runAction("leader/vote", { candidateCharacterId: candidateDraft })
                      }
                      className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
                    >
                      Cast vote
                    </button>
                    {myVote && (
                      <span className="text-body-sm text-muted">Your vote is recorded.</span>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2 border-t border-card-border pt-4">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-body-lg font-semibold text-foreground">Organizers</h3>
                <span className="text-body-sm text-muted tabular-nums">
                  {organizerCount} {organizerCount === 1 ? "member" : "members"}
                </span>
              </div>
              {organizers.length === 0 ? (
                <p className="text-body text-muted">
                  Nobody has organized this union yet. The first drive puts you on the roster.
                </p>
              ) : (
                <ul className="divide-y divide-card-border">
                  {organizers.map((organizer) => (
                    <li key={organizer.characterId} className="space-y-1.5 py-2.5">
                      <div className="flex items-center justify-between gap-4">
                        <div className="flex min-w-0 items-center gap-2">
                          <Avatar
                            url={organizer.avatarUrl}
                            name={organizer.name}
                            size="h-6 w-6"
                            initialClassName="text-body-sm"
                            borderKey={organizer.borderKey}
                            tintColor={organizer.tintColor}
                          />
                          <Link
                            href={`/character/${organizer.sequentialId ?? organizer.characterId}`}
                            className="truncate text-body font-medium text-primary hover:opacity-80"
                          >
                            {organizer.name}
                          </Link>
                          {organizer.isLeader && (
                            <span className="shrink-0 rounded-full border border-primary/30 bg-primary/15 px-2 py-0.5 text-body-sm font-medium text-primary">
                              President
                            </span>
                          )}
                          {organizer.characterId === myCharacterId && (
                            <span className="shrink-0 text-body-sm text-muted">(you)</span>
                          )}
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-body-sm font-semibold tabular-nums text-foreground">
                            {Math.round(organizer.strength)} strength
                          </div>
                          <div className="text-body-sm tabular-nums text-muted">
                            {organizer.influencePct.toFixed(1)}% of the vote ·{" "}
                            {organizer.organizeCount} drive
                            {organizer.organizeCount === 1 ? "" : "s"}
                          </div>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-card-border/70">
                        <div
                          className={`h-full rounded-full transition-all ${
                            organizer.isLeader ? "bg-primary" : "bg-info/70"
                          }`}
                          style={{
                            width: `${Math.min(100, Math.max(0, organizer.influencePct))}%`,
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <ActionResult result={actionResult} />
          </div>
        )}

        {tab === "sectors" && (
          <>
            <UnionSectorsTable
              key={sectorStatusFilter}
              unionId={union.id}
              approval={union.approval}
              sectors={sectors}
              treasury={union.treasury}
              myActions={myActions}
              canOrganize={isLeader && !suspended}
              organizeActionCost={organizeSectorActionCost}
              organizeGain={organizeSectorGain}
              actionPending={actionPending}
              initialStatus={sectorStatusFilter}
              onOrganize={(sectorId) => runAction("organize-sector", { sectorId })}
              onOrganizeBatch={runOrganizeBatch}
            />
            {isLeader && !suspended && <ActionResult result={actionResult} />}
          </>
        )}

        {tab === "bargaining" && <UnionPensionSchemePanel scheme={pensionScheme} />}

        {tab === "bargaining" && (
          <UnionBargainingPanel
            unionId={id}
            unionTreasury={union.treasury}
            currentTurn={union.currentTurn}
            isLeader={isLeader && !suspended}
            employers={employerOptions}
            campaigns={bargainingCampaigns}
            onReload={loadData}
          />
        )}

        {tab === "stances" && (
          <div className="space-y-5">
            <UnionCandidateEndorsementsPanel
              unionId={id}
              isLeader={isLeader}
              suspended={suspended}
              membershipStrength={union.membershipStrength ?? 25}
              unionApproval={union.approval}
              endorsements={union.candidateEndorsements ?? []}
              elections={union.endorsableElections ?? []}
              onEndorsed={loadData}
            />
            {actionableBills.length === 0 && endorsements.length === 0 ? (
              <div className="rounded-xl border border-card-border bg-card p-6">
                <EmptyState
                  title="No bills to take a position on"
                  description="There are no active national bills in this union's country and no past stances on record."
                />
              </div>
            ) : (
              <div className="space-y-5">
                {actionableBills.length > 0 && (
                  <div className="overflow-hidden rounded-xl border border-card-border bg-card">
                    <div className="border-b border-card-border bg-card-elevated px-4 py-3">
                      <h3 className="text-body-lg font-semibold text-muted">
                        Active national bills
                      </h3>
                    </div>
                    {isLeader && (
                      <div className="flex flex-wrap items-center gap-3 border-b border-card-border px-4 py-3 text-body-sm">
                        <label className="flex items-center gap-2 font-medium">
                          <input
                            type="checkbox"
                            checked={
                              actionableBills.length > 0 &&
                              actionableBills.every((bill) =>
                                selectedStanceBillIds.includes(bill.billId)
                              )
                            }
                            onChange={(event) =>
                              setSelectedStanceBillIds(
                                event.target.checked
                                  ? actionableBills.map((bill) => bill.billId)
                                  : []
                              )
                            }
                          />
                          Select all ({selectedStanceBillIds.length} selected)
                        </label>
                        <button
                          type="button"
                          disabled={
                            actionPending || suspended || selectedStanceBillIds.length === 0
                          }
                          onClick={() => void runStanceBatch("endorse")}
                          className="rounded-lg border border-success px-3 py-1.5 font-semibold text-success transition-colors disabled:opacity-50"
                        >
                          Endorse selected
                        </button>
                        <button
                          type="button"
                          disabled={
                            actionPending || suspended || selectedStanceBillIds.length === 0
                          }
                          onClick={() => void runStanceBatch("oppose")}
                          className="rounded-lg border border-error px-3 py-1.5 font-semibold text-error transition-colors disabled:opacity-50"
                        >
                          Oppose selected
                        </button>
                      </div>
                    )}
                    <ul className="divide-y divide-card-border">
                      {actionableBills.map((bill) => (
                        <li
                          key={bill.billId}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-body"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {isLeader && (
                              <input
                                type="checkbox"
                                aria-label={`Select ${bill.billTitle}`}
                                checked={selectedStanceBillIds.includes(bill.billId)}
                                onChange={(event) =>
                                  setSelectedStanceBillIds((current) =>
                                    event.target.checked
                                      ? [...current, bill.billId]
                                      : current.filter((billId) => billId !== bill.billId)
                                  )
                                }
                              />
                            )}
                            <div className="min-w-0">
                              <Link
                                href={`/congress/bills/${bill.billId}`}
                                className="font-medium text-primary hover:underline"
                              >
                                {bill.billTitle}
                              </Link>
                              <p className="text-body-sm capitalize text-muted">
                                {bill.status.replaceAll("_", " ")}
                              </p>
                            </div>
                          </div>
                          {isLeader ? (
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={actionPending || suspended}
                                onClick={() =>
                                  runAction("endorse", {
                                    billId: bill.billId,
                                    stance: "endorse",
                                  })
                                }
                                className={`rounded-lg border px-3 py-1.5 text-body-sm font-semibold transition-colors disabled:opacity-50 ${
                                  bill.stance === "endorse"
                                    ? "border-success bg-success/15 text-success"
                                    : "border-card-border hover:bg-card-elevated"
                                }`}
                              >
                                Endorse
                              </button>
                              <button
                                type="button"
                                disabled={actionPending || suspended}
                                onClick={() =>
                                  runAction("endorse", {
                                    billId: bill.billId,
                                    stance: "oppose",
                                  })
                                }
                                className={`rounded-lg border px-3 py-1.5 text-body-sm font-semibold transition-colors disabled:opacity-50 ${
                                  bill.stance === "oppose"
                                    ? "border-error bg-error/15 text-error"
                                    : "border-card-border hover:bg-card-elevated"
                                }`}
                              >
                                Oppose
                              </button>
                            </div>
                          ) : bill.stance ? (
                            <StanceBadge stance={bill.stance} />
                          ) : (
                            <span className="text-body-sm text-muted">No position</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {historicalEndorsements.length > 0 && (
                  <div className="overflow-hidden rounded-xl border border-card-border bg-card">
                    <div className="border-b border-card-border bg-card-elevated px-4 py-3">
                      <h3 className="text-body-lg font-semibold text-muted">Past stances</h3>
                    </div>
                    <ul className="divide-y divide-card-border">
                      {historicalEndorsements.map((endorsement) => (
                        <li
                          key={endorsement.billId}
                          className="flex items-center gap-3 px-4 py-3 text-body"
                        >
                          <StanceBadge stance={endorsement.stance} />
                          <Link
                            href={`/congress/bills/${endorsement.billId}`}
                            className="text-foreground hover:text-primary hover:underline"
                          >
                            {endorsement.billTitle}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
