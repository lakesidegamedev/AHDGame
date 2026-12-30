"use client";
import { PublicPositions } from "@/app/campaign-manager/components/PublicPositions";

import Link from "next/link";
import React, { useState, useEffect, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSignedIn } from "@/contexts/AuthDataContext";
import { resolveElectionYear } from "@/lib/utils/formatters";
import { useGameTurnStatus } from "@/hooks/useGameEvents";
import { DEFAULT_CYCLE_ANCHOR_CONTEXT } from "@/lib/elections/cycleAnchorContext";
import {
  US_PRESIDENTIAL_METHOD_LABELS,
  usesNationalUsPresidentialVote,
} from "@/lib/countries/us/elections/presidentialAmendment";
import { ElectionNavigation } from "./ElectionNavigation";
import { ElectionHeader } from "./ElectionHeader";
import { AdminSection } from "./AdminSection";
import { ElectionScheduleCard } from "./ElectionScheduleCard";
import { PrimaryPhaseNote } from "./PrimaryPhaseNote";
import dynamic from "next/dynamic";
// Mutually exclusive phase bodies: an election is upcoming, in a primary, or in
// its general phase. They are loaded on demand.
const PhaseFallback = () => (
  <div className="h-64 animate-pulse rounded-lg bg-muted" aria-hidden="true" />
);

const UpcomingElectionView = dynamic(
  () => import("./UpcomingElectionView").then((m) => m.UpcomingElectionView),
  { loading: PhaseFallback }
);
import { RunningMateInvitationPanel } from "./RunningMateInvitationPanel";

const GeneralPhaseView = dynamic(
  () => import("./GeneralPhaseView").then((m) => m.GeneralPhaseView),
  { loading: PhaseFallback }
);
const PrimaryPhaseView = dynamic(
  () => import("./PrimaryPhaseView").then((m) => m.PrimaryPhaseView),
  { loading: PhaseFallback }
);
import { PrimaryMapPills } from "./PrimaryMapPills";
import { ElectionDetailSkeleton } from "./ElectionDetailSkeleton";
import type { ElectionDetail } from "./ElectionDetailTypes";
import BackButton from "@/components/BackButton";
import { presidentialTitle } from "../blend/presidentialTitle";
import { presidentialResultsLive } from "../blend/liveState";
import type { ElectionResultsResponse } from "@/lib/elections/liveResults/types";
import { BLEND } from "@/components/blend/tokens";
import { useNightWatch } from "../night/useNightBroadcast";
import { isNightWindow } from "../night/nightModel";
import { captureProductEvent } from "@/lib/analytics/capture";
import { getStoredConsent } from "@/components/CookieConsent";
import { useConfirmDialog } from "@/hooks/useConfirmDialog";
import { closedFilingLine } from "@/components/elections/raceEntry/entryCard";
import { useRaceEntry } from "@/components/elections/raceEntry/useRaceEntry";
import { RaceModeProvider } from "../blend/raceMode/RaceModeContext";
import { useRaceMode } from "../blend/raceMode/useRaceMode";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

// The stage screens are mutually exclusive: a race is concluded, in its general
// phase, in its primary, or in the final-night broadcast, and exactly one of
// them renders. Each gets its own chunk behind the same skeleton the page
// already shows while results load, so a reader only downloads the screen they
// are looking at instead of all four (about 130 KB of source). The state
// organisation panel is likewise only reached from the US presidential
// upcoming view.
const StageFallback = () => <ElectionDetailSkeleton />;

const ResultsBlendView = dynamic(
  () => import("../blend/ResultsBlendView").then((m) => m.ResultsBlendView),
  { loading: StageFallback }
);
const GeneralBlendView = dynamic(
  () => import("../blend/GeneralBlendView").then((m) => m.GeneralBlendView),
  { loading: StageFallback }
);
const PrimaryBlendView = dynamic(
  () => import("../blend/PrimaryBlendView").then((m) => m.PrimaryBlendView),
  { loading: StageFallback }
);
const NightBroadcast = dynamic(
  () => import("../night/NightBroadcast").then((m) => m.NightBroadcast),
  { loading: StageFallback }
);
const StateOrganizationTab = dynamic(
  () =>
    import("@/app/political-operations/components/StateOrganizationTab").then(
      (m) => m.StateOrganizationTab
    ),
  {
    loading: () => <div className="h-64 animate-pulse rounded-lg bg-muted" aria-hidden="true" />,
  }
);

interface ElectionDetailClientProps {
  id: string;
  /** Server-rendered first paint. Null when the server load failed or the
   *  viewer is unauthenticated — the client then falls back to fetching. */
  initialElection: ElectionDetail | null;
}

export function ElectionDetailClient({ id, initialElection }: ElectionDetailClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const cycle = searchParams.get("cycle");
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog();

  const [election, setElection] = useState<ElectionDetail | null>(initialElection);
  const [wire, setWire] = useState<string[]>([]);
  const [results, setResults] = useState<ElectionResultsResponse | null>(null);
  /** Race whose results payload failed to load, so the page stops waiting on it. */
  const [resultsFailedId, setResultsFailedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(initialElection === null);
  const [error, setError] = useState("");
  const [adminOpen, setAdminOpen] = useState(false);
  const fallbackCountry = countryHasFeature("ukUi", searchParams.get("country")?.toUpperCase())
    ? "uk"
    : "us";

  // Preset-aware cycle anchor (1991 vs 2019 starting-year). Read here so the
  // hook fires unconditionally on every render — it MUST sit above the
  // `loading` / `error` early-returns below, otherwise React reports a
  // "rendered more hooks than during the previous render" violation when
  // the loading state flips from true to false.
  const turnStatus = useGameTurnStatus();
  const larpBaseYear = turnStatus?.startingYear ?? DEFAULT_CYCLE_ANCHOR_CONTEXT.startingYear;
  const cycleCtx = {
    startingYear: larpBaseYear,
    preset: turnStatus?.preset ?? DEFAULT_CYCLE_ANCHOR_CONTEXT.preset,
  };

  // US presidential final hour: from the last turn interval the page watches
  // the results payload and hands the whole screen to the election-night
  // broadcast while `night` is present. `pending` holds the normal screen back
  // until the first payload lands, so no pre-night projection flashes.
  const nightWatch = useNightWatch(
    election?.id ?? null,
    election != null && isNightWindow(election)
  );

  const fetchElection = useCallback(async () => {
    try {
      const url = cycle
        ? `/api/elections?id=${encodeURIComponent(id)}&view=full&cycle=${cycle}`
        : `/api/elections?id=${encodeURIComponent(id)}&view=full`;
      const res = await fetch(url);
      if (!res.ok) {
        if (res.status === 404) {
          // Only redirect when the route param itself names a presidential seat slug,
          // and always scope the lookup to that country so non-US races never jump to US.
          const parts = id.split("-");
          if (parts.length === 2 && parts[1].toLowerCase() === "president" && parts[0].length > 0) {
            try {
              const presRes = await fetch(
                `/api/elections/active-president?country=${encodeURIComponent(parts[0].toUpperCase())}`
              );
              if (presRes.ok) {
                const presData = await presRes.json();
                if (presData.id && presData.id !== id) {
                  router.replace(`/elections/${presData.id}`);
                  return;
                }
              }
            } catch {
              // non-fatal - fall through to error display
            }
          }
          setError("Election not found");
        } else {
          setError("Failed to load election");
        }
        return;
      }
      const wrapper = await res.json();
      const data: ElectionDetail = {
        ...wrapper.election,
        allCandidates: wrapper.election.candidates,
      };
      setElection(data);
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  }, [id, cycle, router]);

  // The server already rendered `initialElection`; refetching immediately would
  // double every page load for no new data. Later polls still run below.
  const seededRef = React.useRef(initialElection !== null);
  useEffect(() => {
    if (seededRef.current) {
      seededRef.current = false;
      return;
    }
    fetchElection();
  }, [fetchElection]);

  // Per-race wire headlines for the Blend ticker. A quiet race returns an
  // empty list and the strip renders nothing.
  //
  // Polled on the same cadence as the race itself (see the interval below).
  // Fetching once would freeze the strip at page load: the delegate race and
  // the board would move on a turn boundary while the returns beside them still
  // showed whatever had happened before the reader opened the page.
  //
  // Only fetched where the ticker will draw it: a presidential race with
  // results coming in, for a signed-in reader. The feed is sign-in only, so a
  // signed-out visitor's request could only 401.
  const signedIn = useSignedIn();
  const wireWanted =
    signedIn &&
    election?.electionType === "president" &&
    countryHasFeature("usUi", election.countryId) &&
    presidentialResultsLive(election);
  const fetchWire = React.useCallback(
    async (signal?: AbortSignal) => {
      if (!wireWanted) return;
      try {
        const res = await fetch(`/api/elections/${id}/wire?limit=8`, { signal });
        if (!res.ok) return;
        const data = await res.json();
        setWire(
          Array.isArray(data?.items)
            ? data.items.map((i: { headline: string }) => i.headline).filter(Boolean)
            : []
        );
      } catch {
        // non-critical: the ticker keeps whatever it last had
      }
    },
    [id, wireWanted]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchWire(controller.signal);
    return () => controller.abort();
  }, [fetchWire]);

  // A concluded presidential race renders the Blend results screen, which is
  // built over the live-results payload (it carries the called flags and the
  // EV threshold the detail payload does not).
  //
  // Keyed on `election.id`, NOT the route param. A Previous/Next link carries
  // the seat-id form ("/elections/US-president?cycle=3"), so on a historical
  // race the param is "US-president" and the results route rejects it with a
  // 400 — which silently dropped every past presidential race back to the
  // legacy view. `election.id` is always the resolved ObjectId. Same rule the
  // sub-region maps in GeneralPhaseView already follow.
  const resultsId = election?.id ?? null;
  const needsResults =
    election?.isEnded === true &&
    (election.electionType === "president" ||
      election.allCandidates.some((candidate) => candidate.isYou));
  useEffect(() => {
    if (!needsResults || !resultsId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/elections/${resultsId}/results`);
        if (!res.ok) {
          if (!cancelled) setResultsFailedId(resultsId);
          return;
        }
        const payload = (await res.json()) as ElectionResultsResponse;
        // Defensive against a stale proxy/cache response as well as client
        // navigation races: a payload may render only the race it names.
        if (!cancelled && payload.election.id === resultsId) setResults(payload);
      } catch {
        // non-critical: the page falls back to the existing concluded view
        if (!cancelled) setResultsFailedId(resultsId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [resultsId, needsResults]);

  useEffect(() => {
    if (
      !election?.isEnded ||
      !results ||
      !["resolved", "completed"].includes(results.election.status) ||
      getStoredConsent() !== "accepted"
    )
      return;
    const ownCandidateIds = new Set(
      election.allCandidates.filter((candidate) => candidate.isYou).map((candidate) => candidate.id)
    );
    const ownSeatedCandidate = results.candidates.find(
      (candidate) => ownCandidateIds.has(candidate.id) && (candidate.seatsProjected ?? 0) > 0
    );
    const winnerId =
      results.summary.projectedWinner && ownCandidateIds.has(results.summary.projectedWinner)
        ? results.summary.projectedWinner
        : ownSeatedCandidate?.id;
    if (!winnerId) return;
    const key = `ahd:election-won:${results.election.id}`;
    try {
      if (window.localStorage.getItem(key)) return;
      window.localStorage.setItem(key, "1");
      const ranked = [...results.candidates].sort((a, b) => b.voteSharePct - a.voteSharePct);
      const winner = ranked.find((candidate) => candidate.id === winnerId);
      const runner = ownSeatedCandidate
        ? ranked.find((candidate) => (candidate.seatsProjected ?? 0) === 0)
        : ranked.find((candidate) => candidate.id !== winnerId);
      void captureProductEvent("election_won", {
        outcome_source: "client_view",
        election_id: results.election.id,
        office: results.election.electionType,
        nation_id: results.election.countryId,
        margin: (winner?.voteSharePct ?? 0) - (runner?.voteSharePct ?? 0),
      });
      void captureProductEvent("office_won", {
        office: results.election.electionType,
        nation_id: results.election.countryId,
      });
    } catch {
      // Analytics storage is optional.
    }
  }, [election, results]);

  useEffect(() => {
    let visibilityTimeout: ReturnType<typeof setTimeout> | null = null;

    // Debounced to prevent overlapping fetches on rapid tab focus events
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        if (visibilityTimeout) clearTimeout(visibilityTimeout);
        visibilityTimeout = setTimeout(() => {
          fetchElection();
          void fetchWire();
        }, 100);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      fetchElection();
      void fetchWire();
    }, 60_000);

    return () => {
      clearInterval(t);
      if (visibilityTimeout) clearTimeout(visibilityTimeout);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [fetchElection, fetchWire]);

  const raceEntry = useRaceEntry(election, {
    confirm: confirmDialog,
    onDone: fetchElection,
  });
  const handleEnter = raceEntry.enter;
  const handleWithdraw = raceEntry.withdraw;
  const actionLoading = raceEntry.busy;

  // Race / Campaign mode: only the US Blend presidential screens have a campaign
  // to switch to (not non-US races, down-ballot races, or a race that has not opened).
  const raceMode = useRaceMode({
    enabled:
      election?.electionType === "president" &&
      countryHasFeature("usUi", election.countryId) &&
      !election.isUpcoming,
    myCampaignId: election?.myCampaignId,
    countryId: election?.countryId,
  });
  const campaignMode = raceMode.state.mode === "campaign" && raceMode.state.campaignId !== null;

  if (loading) return <ElectionDetailSkeleton />;

  if (error || !election)
    return (
      <div className="min-h-screen bg-background">
        <div className="mx-auto max-w-4xl px-6 py-12">
          <div className="rounded-xl border border-error/30 bg-error/10 p-6 text-center">
            <p className="text-error">{error || "Election not found"}</p>
            <div className="mt-4">
              <BackButton
                fallbackLabel="Back to Elections"
                fallbackHref={`/country/${fallbackCountry}/elections`}
              />
            </div>
          </div>
        </div>
      </div>
    );

  // Trust the server's phase calculation (uses game time service)
  const localIsUpcoming = election.isUpcoming;
  const localInPrimary = election.inPrimary;
  const localIsEnded = election.isEnded;
  const usPresidentialMethod = election.usPresidentialMethod;
  const usesNationalVote = usesNationalUsPresidentialVote(usPresidentialMethod);

  // Round links for every two-round presidential race, US national vote or not.
  const firstRoundElectionId =
    election.presidentialFirstRoundId ?? election.usPresidentialFirstRoundId;
  const runoffElectionId = election.presidentialRunoffId ?? election.usPresidentialRunoffId;
  const amInRace = election.allCandidates.some((c) => c.isYou);
  // Entry is only open during the primary phase (shared rules, raceEntry/entryRules).
  const { canWithdraw } = raceEntry;
  const { canEnter } = raceEntry;

  // Election year = the year the general election takes place (voting year).
  // Prefers the baked `electionYear` on the doc (set at spawn under the active
  // preset); falls back to the preset-aware `cycleCtx` for legacy/un-backfilled
  // rows so 1991 games still show 1992-era labels and 2019 games show 2024 GE.
  const electionYear = resolveElectionYear(election, cycleCtx);
  const activeParties = election.byParty.filter((g) => g.candidates.length > 0);

  const isGeneralPhase = !localInPrimary && !localIsUpcoming;
  const showGeneralPanel = isGeneralPhase;

  // How many candidates advance from the primary — driven by the country's
  // `governmentType` (presidential → 1, parliamentary → 3, onePartyState → 7),
  // except single-winner executive races (governor/president) which always
  // advance 1, and US House which advances 3 when redistricting is on.
  //
  // Resolved server-side in `_enrichElection` and read off the payload rather
  // than recomputed here: `getPrimaryWinnersForElection` needs gameState, so a
  // client-side call has to have the flag shipped to it and can silently
  // disagree with the cap the turn resolver actually enforced. Legacy payloads
  // without the field fall back to 1.
  const advancingCount = election.primaryAdvanceCount ?? 1;

  const currentResults = results?.election.id === election.id ? results : null;

  // The presidential stage's left rail opens with the cycle navigation, the
  // reader's own action on the race, and the two guides. These used to sit in
  // the old page header below the stage, which the desktop no longer renders.
  // `?state=OH` opens that state on the stage (the old per-state page
  // redirects here). Only a plain state code is honoured.
  // In Campaign mode the old campaign deep link (`?tab=field&region=OH`) opens
  // that state on the map too, since the map is the way into a state's actions.
  const stateParam =
    searchParams.get("state")?.toUpperCase() ??
    (raceMode.slots.mapAbove ? (searchParams.get("region")?.toUpperCase() ?? null) : null);
  const focusStateParam = stateParam && /^[A-Z]{2}$/.test(stateParam) ? stateParam : null;

  const stageRailTop = (
    <div>
      <ElectionNavigation election={election} showLiveLink={presidentialResultsLive(election)} />
      <p className="mb-1 text-body-sm text-muted">
        <Link href="/wiki/reference-offices" className="text-primary hover:underline">
          What the presidency can do
        </Link>
        {" · "}
        <Link href="/guides/running-for-office" className="text-primary hover:underline">
          How to run for president
        </Link>
      </p>
    </div>
  );

  // The reader's own action on the race sits in a strip under the masthead,
  // above the map, so it is not buried under the map on a phone.
  // A pending running-mate invitation for the reader.
  const invitationPanel = (
    <RunningMateInvitationPanel election={election} electionId={id} onAnswered={fetchElection} />
  );
  const entryActions =
    election.myCharId && !localIsEnded && (canEnter || canWithdraw) ? (
      <div className="flex gap-2">
        {canEnter && (
          <button
            onClick={handleEnter}
            disabled={actionLoading}
            className="flex-1 rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
          >
            {actionLoading ? "…" : "Enter race"}
          </button>
        )}
        {canWithdraw && (
          <button
            onClick={handleWithdraw}
            disabled={actionLoading}
            className="flex-1 rounded-lg border border-error/50 bg-error/10 px-4 py-2 text-body font-semibold text-error transition-colors hover:bg-error/20 disabled:opacity-50"
          >
            {actionLoading ? "…" : "Withdraw"}
          </button>
        )}
      </div>
    ) : election.myCharId &&
      !localIsEnded &&
      !localIsUpcoming &&
      raceEntry.entryBlock === "nominationsUnavailable" ? (
      <p className="text-body-sm text-muted">
        {closedFilingLine(election.primaryEndTurn, {
          generalOnly: election.primaryDurationHours === 0,
          endTurn: election.endTurn,
        })}{" "}
        Open races in your home region are listed under your country&apos;s elections.
      </p>
    ) : null;
  const hasInvitation =
    !!election.myCharId &&
    !localIsEnded &&
    election.allCandidates.some((c) => c.pendingRunningMateCharacterId === election.myCharId);
  const stageActions =
    hasInvitation || entryActions ? (
      <>
        {hasInvitation ? invitationPanel : null}
        {entryActions}
      </>
    ) : null;

  // Below the stage only what the stage does not already show: the race
  // detail tabs (campaign presence, trends, state drivers, turnout and the
  // factor ledger) for a presidential race, whichever have data in its
  // current phase, and the admin tools for admins. The old "Also on this race" block (the old header, a second map,
  // the schedule, a second results table) repeated the stage and is gone.
  const showRaceDetail =
    election.electionType === "president" &&
    countryHasFeature("usUi", election.countryId) &&
    !localIsUpcoming &&
    !campaignMode;
  const desktopTail =
    showRaceDetail || election.isAdmin ? (
      <div className="mx-auto max-w-7xl px-4 pb-10 sm:px-6 lg:px-8">
        {showRaceDetail ? (
          <section className="pt-8" aria-label="Race detail">
            <GeneralPhaseView
              election={election}
              electionId={id}
              localInPrimary={localInPrimary}
              localIsEnded={localIsEnded}
              amInRace={amInRace}
              onSuccess={fetchElection}
              tabbedDetail
              detailOnly
            />
          </section>
        ) : null}
        {election.isAdmin ? (
          <AdminSection
            electionId={id}
            electionType={election.electionType}
            isAdmin={election.isAdmin}
            adminOpen={adminOpen}
            localInPrimary={localInPrimary}
            localIsEnded={localIsEnded}
            candidates={election.allCandidates}
            onToggleAdmin={() => setAdminOpen((o) => !o)}
            onSuccess={fetchElection}
          />
        ) : null}
      </div>
    ) : null;

  if (nightWatch.pending) return <ElectionDetailSkeleton />;
  if (nightWatch.hold.show && nightWatch.data) {
    return (
      <div className="min-h-screen" style={{ background: BLEND.page, color: BLEND.ink }}>
        {confirmDialogNode}
        <NightBroadcast
          data={nightWatch.data}
          contingent={{ result: election.generalVotes?.contingentResult }}
          concludedHref={`/elections/${election.id}`}
          onContinue={nightWatch.hold.dismiss}
        />
      </div>
    );
  }

  // Concluded presidential race: the same Blend results screen the live
  // dashboard uses, chipped "Concluded". Holds on the skeleton until the
  // results payload arrives, so the old page does not flash first, and falls
  // through to it only if the payload fails to load.
  if (
    countryHasFeature("usUi", election.countryId) &&
    election.electionType === "president" &&
    !usesNationalVote &&
    localIsEnded &&
    !currentResults &&
    resultsFailedId !== election.id
  ) {
    return <ElectionDetailSkeleton />;
  }
  if (
    countryHasFeature("usUi", election.countryId) &&
    election.electionType === "president" &&
    !usesNationalVote &&
    localIsEnded &&
    currentResults
  ) {
    return (
      <RaceModeProvider value={raceMode.slots}>
        <div className="min-h-screen" style={{ background: BLEND.page, color: BLEND.ink }}>
          {confirmDialogNode}
          <ResultsBlendView
            data={currentResults}
            route="concluded"
            election={election}
            stageTitle={presidentialTitle(electionYear)}
            stageNav={stageRailTop}
            initialFocus={focusStateParam}
          />

          <div className="mx-auto max-w-6xl px-4 py-4">
            <PublicPositions electionId={election.id} />
          </div>
          {desktopTail}
        </div>
      </RaceModeProvider>
    );
  }

  // Proposal D's general screen is the presidential electoral-college view: an
  // EV bar, a state tile board and persuasion drivers. Down-ballot races have
  // no college, so they keep the existing view.
  if (
    countryHasFeature("usUi", election.countryId) &&
    election.electionType === "president" &&
    !usesNationalVote &&
    isGeneralPhase &&
    !localIsEnded &&
    !localIsUpcoming
  ) {
    return (
      <RaceModeProvider value={raceMode.slots}>
        <div className="min-h-screen" style={{ background: BLEND.page, color: BLEND.ink }}>
          {confirmDialogNode}
          <GeneralBlendView
            election={election}
            electionId={id}
            wire={wire}
            onRefresh={fetchElection}
            stageTitle={presidentialTitle(electionYear)}
            stageNav={stageRailTop}
            stageActions={stageActions}
            initialFocus={focusStateParam}
          />

          {/* Everything the hero above does not already say. The college bar, the
            per-ticket tally and the deadline strip all appear up there, so the
            blocks below are asked to leave them out rather than print the same
            standing twice on one page. */}
          <div className="mx-auto max-w-6xl px-4 py-4">
            <PublicPositions electionId={election.id} />
          </div>
          {desktopTail}
        </div>
      </RaceModeProvider>
    );
  }

  // Proposal D covers the presidential primary specifically: a delegate race
  // across party fields. Down-ballot races have no delegate model, so they keep
  // the existing view.
  if (
    countryHasFeature("usUi", election.countryId) &&
    election.electionType === "president" &&
    localInPrimary &&
    !localIsUpcoming
  ) {
    return (
      <RaceModeProvider value={raceMode.slots}>
        <div className="min-h-screen" style={{ background: BLEND.page, color: BLEND.ink }}>
          {confirmDialogNode}
          <PrimaryBlendView
            election={election}
            wire={wire}
            onRefresh={fetchElection}
            stageTitle={presidentialTitle(electionYear)}
            stageNav={stageRailTop}
            stageActions={stageActions}
            initialFocus={focusStateParam}
          />

          {desktopTail}
        </div>
      </RaceModeProvider>
    );
  }

  // A race the Blend screens do not cover (its results failed to load) still
  // opens a campaign named in the link, rather than dropping it.
  if (campaignMode && raceMode.slots.campaign) {
    return (
      <div className="min-h-screen" style={{ background: BLEND.page, color: BLEND.ink }}>
        {confirmDialogNode}
        {raceMode.slots.switcher ? (
          <div className="px-4 py-3 sm:px-6">{raceMode.slots.switcher}</div>
        ) : null}
        {raceMode.slots.campaign}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-6xl overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8">
        <ElectionNavigation election={election} />
        <PublicPositions electionId={election.id} />
        {confirmDialogNode}

        <ElectionHeader
          election={election}
          electionYear={electionYear}
          localInPrimary={localInPrimary}
          localIsEnded={localIsEnded}
          localIsUpcoming={localIsUpcoming}
          canEnter={canEnter}
          canWithdraw={canWithdraw}
          actionLoading={actionLoading}
          onEnter={handleEnter}
          onWithdraw={handleWithdraw}
        />

        {usesNationalVote && (
          <div className="mb-4 space-y-1 text-body-sm text-muted">
            <p>
              {US_PRESIDENTIAL_METHOD_LABELS[usPresidentialMethod]}
              {election.specialPresidentRound === 2 && " · Runoff"}
            </p>
            {election.generalVotes?.usPresidentialWinnerId && (
              <p>
                Elected ticket:{" "}
                {
                  election.generalVotes.candidateNames?.[
                    election.generalVotes.usPresidentialWinnerId
                  ]
                }
              </p>
            )}
          </div>
        )}

        {(firstRoundElectionId || runoffElectionId) && (
          <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm text-muted">
            {firstRoundElectionId && (
              <Link className="text-primary underline" href={`/elections/${firstRoundElectionId}`}>
                View the first round
              </Link>
            )}
            {runoffElectionId && (
              <Link className="text-primary underline" href={`/elections/${runoffElectionId}`}>
                View the runoff
              </Link>
            )}
          </div>
        )}

        {/* Two columns from `lg` up. The old single `max-w-4xl` column left the
            right third of a desktop viewport empty on every state race. The
            rail carries the schedule and admin tools; the body carries the
            phase content. On mobile the grid collapses and the rail renders
            first, so the countdown stays above the fold. */}
        <div className="grid grid-cols-1 gap-x-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <aside className="lg:col-start-2 lg:row-start-1">
            <div className="lg:sticky lg:top-6">
              <ElectionScheduleCard
                election={election}
                localIsUpcoming={localIsUpcoming}
                localInPrimary={localInPrimary}
                localIsEnded={localIsEnded}
              />

              <AdminSection
                electionId={id}
                electionType={election.electionType}
                isAdmin={election.isAdmin}
                adminOpen={adminOpen}
                localInPrimary={localInPrimary}
                localIsEnded={localIsEnded}
                candidates={election.allCandidates}
                onToggleAdmin={() => setAdminOpen((o) => !o)}
                onSuccess={fetchElection}
              />

              {(localInPrimary || localIsUpcoming) && (
                <PrimaryMapPills election={election} activeParties={activeParties} />
              )}
            </div>
          </aside>

          <div className="min-w-0 lg:col-start-1 lg:row-start-1">
            {invitationPanel}
            <PrimaryPhaseNote
              election={election}
              localInPrimary={localInPrimary}
              advancingCount={advancingCount}
            />

            {localIsUpcoming ? (
              <UpcomingElectionView
                election={election}
                electionId={id}
                activeParties={activeParties}
                canEnter={canEnter}
                actionLoading={actionLoading}
                advancingCount={advancingCount}
                onEnter={handleEnter}
                onRemoveSuccess={fetchElection}
              />
            ) : showGeneralPanel ? (
              <GeneralPhaseView
                election={election}
                electionId={id}
                localInPrimary={localInPrimary}
                localIsEnded={localIsEnded}
                amInRace={amInRace}
                onSuccess={fetchElection}
              />
            ) : (
              <PrimaryPhaseView
                election={election}
                electionId={id}
                activeParties={activeParties}
                localInPrimary={localInPrimary}
                localIsEnded={localIsEnded}
                canEnter={canEnter}
                actionLoading={actionLoading}
                advancingCount={advancingCount}
                onEnter={handleEnter}
                onRemoveSuccess={fetchElection}
              />
            )}

            {/* Campaign Presence is the presidential ground-game build-up
                loop. It lives on Political Operations, but that page is not
                where candidates actually sit. Every other presidential phase
                renders the stage, which carries presence on its own map, so
                this only reaches the upcoming page (you invest between
                cycles). */}
            {countryHasFeature("usUi", election.countryId) &&
              election.gameState?.regionMode !== "rp" &&
              election.electionType === "president" &&
              !!election.myCharId && (
                <section id="state-org" className="mt-6 scroll-mt-6">
                  <StateOrganizationTab showHubLink />
                </section>
              )}
          </div>
        </div>
      </div>
    </div>
  );
}
