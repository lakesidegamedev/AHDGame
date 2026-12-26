import { CDN_LOGO_URL } from "@/lib/images/staticCdnAssets";
import { WikiHelpLink } from "@/components/wiki/WikiHelpLink";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { MapPin } from "lucide-react";
import { formatCount, formatPercent, formatScore } from "@/lib/ui/numbers";
import { getDb } from "@/lib/mongodb";
import type { Election } from "@/lib/db/types/election";
import type { PlayerEndorsement } from "@/lib/db/types/nppInfluence";
import type { PoliticalParty } from "@/lib/db/types/party";
import { type PrimaryStateData } from "@/components/PrimaryElectoralMap";
import { PrimaryMapWithLinks } from "./PrimaryMapWithLinks";
import {
  getPrimaryWaveSchedule,
  resolvePartyFamily,
  getTotalDelegatesForFamily,
  getDelegateMajority,
  type PrimaryCalendarFamily,
} from "@/lib/constants/primaryCalendar";
import { presidentialRulesetFor } from "@/lib/elections/presidentialRuleset";
import { ELECTORAL_VOTE_UNITS } from "@/lib/constants/states";
import { getPartyHex } from "@/lib/utils/politics";
import { getGameClock } from "@/lib/time/gameClock.server";
import { getSiteUrl } from "@/lib/siteMetadata";
import { getAuthUser } from "@/lib/auth";
import { summarizePrimaryProjection } from "@/lib/elections/presidentialPrimaryDisplay";
import { PrimaryCampaignControls } from "@/components/elections/primary/PrimaryCampaignControls";
import { EndorseButton } from "./EndorseButton";
import { GlossaryTerm } from "@/components/ui/GlossaryTerm";
import { PrimaryShellClient } from "./PrimaryShellClient";
import {
  buildPrimaryViewModel,
  isInStaggerWindow,
  resolvePrimaryTurnsToEnd,
} from "@/lib/elections/primaryViewModel";
import { loadPrimaryPartyData, type PrimaryDetailViewer } from "@/lib/elections/primaryPartyDetail";
import { NppAbbr } from "@/components/elections/NppAbbr";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { playerEndorsementsCollection } from "@/lib/db/repositories/playerEndorsements";

// Presidential primary standings can change every turn and after live player
// actions (endorsements, surge, in-state campaigning), so cached route output
// can drift from the election detail and state pages. Force fresh rendering.
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ partyId: string }>;
  /** `?state=CA` selects which state's carve-up to show in the new shell. */
  searchParams?: Promise<{ state?: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { partyId } = await params;

  const db = await getDb();
  const sequentialId = Number(partyId);
  let party: PoliticalParty | null = null;
  if (Number.isFinite(sequentialId)) {
    party = await politicalPartiesCollection(db).findOne(
      { countryId: "US", sequentialId },
      { projection: { name: 1, abbreviation: 1, logoUrl: 1 } }
    );
  }
  if (!party) {
    party = await politicalPartiesCollection(db).findOne(
      { countryId: "US", abbreviation: partyId },
      { projection: { name: 1, abbreviation: 1, logoUrl: 1 } }
    );
  }
  if (!party) return {};

  const title = `${party.name} Presidential Primary | A House Divided`;
  const description = `Live delegate count, state-by-state results, and projections for the ${party.name} presidential primary.`;
  const url = `${getSiteUrl()}/president/primary/${partyId}`;
  const image = party.logoUrl || CDN_LOGO_URL;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      type: "website",
      url,
      images: [{ url: image, width: 512, height: 512, alt: party.name }],
    },
    twitter: { card: "summary", title, description, images: [image] },
  };
}

const STATE_IDS = [...new Set(ELECTORAL_VOTE_UNITS.map((u) => u.stateId))];

/**
 * The race and this party's assembled detail.
 *
 * The assembly itself lives in `buildPrimaryPartyDetail`, shared with the Blend
 * primary screen's endpoint, so the two surfaces cannot report different
 * figures for the same contest. What stays here is what only this page shows:
 * the choropleth, endorsements and the tier strip.
 */
async function loadPrimaryData(partySlug: string, viewer: PrimaryDetailViewer | null) {
  const db = await getDb();

  const election = await electionsCollection(db).findOne({
    electionType: "president",
    countryId: "US",
    status: "active",
  });
  if (!election) return null;

  const data = await loadPrimaryPartyData(db, { election, partyId: partySlug, viewer });
  if (!data) return null;

  return { db, election, ...data };
}

export default async function PartyPrimaryPage({ params, searchParams }: PageProps) {
  const { partyId } = await params;
  const sp = (await searchParams) ?? {};
  const requestedState = sp.state?.toUpperCase();
  // Resolve the viewer up front: the builder needs them to report the campaign
  // block, and it resolves the active profile exactly as the endpoint does, so
  // both surfaces agree about whose campaign is on screen.
  const viewer = await getAuthUser();
  const data = await loadPrimaryData(
    partyId,
    viewer?.userId
      ? { userId: viewer.userId, activeCharacterId: viewer.activeCharacterId ?? null }
      : null
  );
  if (!data) notFound();

  const {
    db,
    election,
    detail,
    party,
    candidates,
    tally,
    projection,
    charMap,
    nppMap,
    endorsementCounts,
    endorsementNames,
    allocationByState,
    candidateColorMap,
    apportionmentPreset,
    viewerCharacter: viewerChar,
  } = data;
  const partyKey = detail.partyId;

  // The viewer's own endorsement in this race, which only this page shows.
  let viewerEndorsedCandidateId: string | null = null;
  if (viewerChar) {
    const activeEnd = await playerEndorsementsCollection(db).findOne({
      characterId: viewerChar._id,
      electionId: election._id,
      isActive: true,
    });
    if (activeEnd) viewerEndorsedCandidateId = activeEnd.candidateId.toString();
  }

  const viewerIsLoggedInWithCharacter = viewerChar !== null;

  const family: PrimaryCalendarFamily = resolvePartyFamily(partyKey, {
    primaryCalendar: party.primaryCalendar ?? null,
    economicPosition: party.economicPosition,
  });
  const totalDelegates = getTotalDelegatesForFamily(family);
  const majorityThreshold = getDelegateMajority(family);

  const clock = await getGameClock();
  // Turns until the final (T-0) closing wave fires, computed turn-first to match
  // the stagger engine (`runPrimaryStaggerWaveIfDue`). The turn counter is the
  // source of truth: it freezes on pause and does not drift when the cron falls
  // behind wall-clock. Reading `primaryEndTime` here instead would push the
  // calendar ahead of the engine — the UI would show "Super Tuesday now" while
  // the engine, correctly, has not yet reached its stagger window. `null` when
  // no deadline is set; negative once the primary has closed.
  const turnsToEnd = resolvePrimaryTurnsToEnd({
    primaryEndTurn: election.primaryEndTurn,
    primaryEndTime: election.primaryEndTime,
    currentTurn: clock.currentTurn,
    now: clock.now,
  });
  // Non-negative value for the calendar's "fires in N turns" labels.
  const displayTurnsToEnd = turnsToEnd != null ? Math.max(0, turnsToEnd) : null;
  const primaryEnded = turnsToEnd != null && turnsToEnd < 0;
  // Wave schedule the race actually runs (compressed for the live 1960 race,
  // stretched for v3+ spawns) so the calendar rows and stagger label match the
  // engine's spacing rather than assuming compressed.
  const primaryWaveSchedule = getPrimaryWaveSchedule(presidentialRulesetFor(election));
  const inStaggerWindow = isInStaggerWindow(turnsToEnd, primaryWaveSchedule);
  const wavesRun = tally?.primaryWaveHistory?.length ?? 0;

  const votedStates = new Set(detail.votedStateIds);

  const partyStateVotes: Record<string, Record<string, number>> = tally?.primaryStateVotes?.[
    partyKey
  ] ?? {};
  const awardedDelegatesByState = tally?.primaryDelegatesByState?.[partyKey] ?? {};
  const awardedDelegates = tally?.primaryDelegates?.[partyKey] ?? {};
  // Single canonical reconciliation: same state-by-state source feeds the
  // delegate share AND the national vote share. Every display number on this
  // overview is derived from `summary` so per-state pages and the overview can
  // never disagree about what was projected.
  const summary = summarizePrimaryProjection({
    stateIds: STATE_IDS,
    family,
    candidateIds: candidates.map((candidate) => candidate._id.toString()),
    totalDelegates: getTotalDelegatesForFamily(family),
    projectedVotesByState: projection.byState,
    actualVotesByState: partyStateVotes,
    awardedDelegatesByState,
    allocationByState: {
      ...allocationByState,
      ...(tally?.primaryAllocationByState?.[partyKey] ?? {}),
    },
    preset: apportionmentPreset,
  });
  const projectedDelegates = summary.delegatesByCandidate;

  const candidateMap = new Map(candidates.map((c) => [c._id.toString(), c]));
  const partyColor = getPartyHex(party.abbreviation ?? party.sequentialId.toString(), party.color);

  // Per-candidate display colours come from the builder, so the deep dive, the
  // board on the Blend screen and the carve-up all draw a candidate the same.
  const colorForCandidate = (candidateId: string | null): string =>
    candidateId ? (candidateColorMap[candidateId] ?? partyColor) : "var(--card-elevated)";

  // Build state colors. For voted states, color by actual winner's party (same color
  // for all candidates of this party — differentiated only in tooltips). For
  // unvoted states, color by projected intra-party winner (semi-transparent).
  // States not on the calendar are grey.
  const summaryByState = new Map(summary.perState.map((s) => [s.stateId, s]));
  const stateData: Record<string, PrimaryStateData> = {};
  for (const stateId of STATE_IDS) {
    const hasVoted = votedStates.has(stateId);
    const stateVotes = partyStateVotes[stateId] ?? {};
    let winnerId: string | null = null;
    const tooltip: string[] = [];
    if (hasVoted) {
      // Scope to live candidates: the tally keeps rows for withdrawn candidates, which surface as Unknown and skew every other share.
      const ranked = Object.entries(stateVotes)
        .filter(([cid, v]) => v > 0 && candidateMap.has(cid))
        .sort(([, a], [, b]) => b - a);
      winnerId = ranked[0]?.[0] ?? null;
      if (winnerId) {
        const winner = candidateMap.get(winnerId);
        const total = ranked.reduce((s, [, v]) => s + v, 0);
        tooltip.push(`Actual results:`);
        for (const [cid, v] of ranked) {
          const c = candidateMap.get(cid);
          const pct = total > 0 ? formatScore((v / total) * 100, 1) : "0";
          tooltip.push(`${c?.characterName ?? "Unknown"} - ${pct}%`);
        }
        const del = awardedDelegatesByState[stateId] ?? {};
        const winDelegates = del[winnerId] ?? 0;
        if (winDelegates > 0) {
          tooltip.push(`${winDelegates} delegates to ${winner?.characterName ?? "winner"}`);
        }
      }
    } else {
      winnerId = projection.stateWinners[stateId] ?? null;
      const projectedStateVotes = Object.entries(projection.byState[stateId] ?? {})
        .filter(([, score]) => score > 0)
        .sort(([, a], [, b]) => b - a);
      if (winnerId && projectedStateVotes.length > 0) {
        const total = projectedStateVotes.reduce((sum, [, score]) => sum + score, 0);
        tooltip.push(`Projected results:`);
        for (const [cid, score] of projectedStateVotes) {
          const projected = candidateMap.get(cid);
          const pct = total > 0 ? formatScore((score / total) * 100, 1) : "0";
          tooltip.push(`${projected?.characterName ?? "Unknown"} - ${pct}%`);
        }
      } else {
        tooltip.push("No projection available");
      }
    }

    const candColor = colorForCandidate(winnerId);

    // Build the delegate-mode overlay for this state: total delegates plus a
    // per-candidate breakdown. Voted states use the actual awarded delegates;
    // upcoming states use the projected delegate allocation from the same
    // canonical summary that feeds the standings table.
    const stateSummary = summaryByState.get(stateId);
    let delegateLabel: string | undefined;
    const delegateTooltip: string[] = [];
    if (stateSummary) {
      delegateLabel =
        stateSummary.delegatesAvailable > 0 ? String(stateSummary.delegatesAvailable) : undefined;
      const delegateSource = hasVoted
        ? (stateSummary.awardedDelegatesByCandidate ?? {})
        : stateSummary.projectedDelegatesByCandidate;
      const rankedDelegates = Object.entries(delegateSource)
        .filter(([, d]) => d > 0)
        .sort(([, a], [, b]) => b - a);
      delegateTooltip.push(
        `${stateSummary.delegatesAvailable} delegate${stateSummary.delegatesAvailable === 1 ? "" : "s"}${
          hasVoted ? " awarded" : " available"
        }`
      );
      if (rankedDelegates.length > 0) {
        for (const [cid, d] of rankedDelegates) {
          const c = candidateMap.get(cid);
          delegateTooltip.push(`${c?.characterName ?? "Unknown"}: ${d}`);
        }
      } else if (stateSummary.delegatesAvailable > 0) {
        delegateTooltip.push("No delegate projection");
      }
    }

    stateData[stateId] = {
      color: winnerId ? candColor : "#2a2a2a",
      phase: hasVoted ? "actual" : winnerId ? "projected" : undefined,
      label: stateId,
      tooltip,
      delegateLabel,
      delegateTooltip,
    };
  }

  const standings = candidates
    .map((c) => {
      const cid = c._id.toString();
      const charId = c.isNPP ? null : (c.characterId?.toString() ?? null);
      const nppId = c.isNPP ? (c.nppId?.toString() ?? null) : null;
      const charDoc = charId ? charMap.get(charId) : null;
      const nppDoc = nppId ? nppMap.get(nppId) : null;
      return {
        candidate: c,
        projectedDelegates: projectedDelegates[cid] ?? 0,
        awardedDelegates: awardedDelegates[cid] ?? 0,
        nationalVoteSharePct: summary.nationalVoteSharePct[cid] ?? 0,
        nationalDelegateSharePct: summary.nationalDelegateSharePct[cid] ?? 0,
        isCamped: Boolean(c.primaryCampaignState),
        campaignState: c.primaryCampaignState ?? null,
        campaignTicks: c.primaryCampaignTicks ?? 0,
        nationalInfluence: charDoc?.nationalInfluence ?? null,
        favorability: charDoc?.favorability ?? nppDoc?.favorability ?? null,
        endorsements: endorsementCounts.get(cid) ?? 0,
        endorsementNames: endorsementNames.get(cid) ?? [],
      };
    })
    .sort((a, b) => b.projectedDelegates - a.projectedDelegates);

  // Party membership check — only characters in this party's primary can endorse
  const viewerInParty = viewerChar?.party === partyKey;

  const nextWave =
    inStaggerWindow && wavesRun < primaryWaveSchedule.waves.length
      ? primaryWaveSchedule.waves[wavesRun]
      : null;

  // Phase 4 — build the view-model that feeds TierSelector + PrimaryCalendar +
  // CarveUpPanel. The projection.byState shape is reused from the existing data
  // load above; the calendar isPast flags use the live tally's votedStates set.
  const primaryViewModel = buildPrimaryViewModel({
    candidates: candidates.map((c) => ({
      id: c._id.toString(),
      name: c.characterName ?? "Unknown",
      color: colorForCandidate(c._id.toString()),
    })),
    // Counted results where a contest has run, the projection only where it
    // has not. Feeding the raw projection here kept the carve-up showing a
    // forecast for states the map directly above it had already called.
    byState: detail.byState,
    votedStateIds: votedStates,
    // Pass the current turn + the election's real `primaryEndTurn` so the
    // view-model's `isPast` flag tracks the turn counter (matching the engine).
    // Falls back to the wall-clock-derived end turn only when `primaryEndTurn`
    // is absent. Both inputs are optional on the view-model; omitting them is a
    // no-op.
    currentTurn: clock.currentTurn,
    primaryEndTurn:
      election.primaryEndTurn ?? (turnsToEnd != null ? clock.currentTurn + turnsToEnd : undefined),
    // Calendar rows follow the race's actual wave spacing.
    schedule: primaryWaveSchedule,
    // Real state names, so the carve-up header and the campaign picker read as
    // places rather than as codes.
    stateNameById: detail.stateNameById,
  });

  // Default selection — URL param wins; otherwise pick the first upcoming
  // wave's first state via the view-model.
  const selectedStateId =
    requestedState && primaryViewModel.stateNameById[requestedState]
      ? requestedState
      : primaryViewModel.defaultSelectedStateId;

  // Build winner-color map for the calendar — uses the existing stateData
  // map's `color` field for past contests.
  const winnerColorByState: Record<string, string | undefined> = {};
  for (const [stateId, info] of Object.entries(stateData)) {
    if (info.phase === "actual") {
      winnerColorByState[stateId] = info.color;
    }
  }
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 pb-16 pt-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <Link
            href={`/elections/${election._id.toString()}`}
            className="text-body-sm text-muted hover:text-foreground transition-colors"
          >
            ← Back to presidential election
          </Link>
          <div className="mt-1 flex items-center gap-2">
            <h1 className="text-heading font-bold" style={{ color: partyColor }}>
              {party.name} Primary
            </h1>
            <WikiHelpLink screen="primaries" />
          </div>
          <p className="text-body text-muted">
            {family === "dem" ? "Democratic-family calendar" : "Republican-family calendar"} —{" "}
            {formatCount(totalDelegates)} total delegates, {formatCount(majorityThreshold)} to win
            outright
          </p>
        </div>
        <div className="text-right">
          <div className="text-body-sm font-medium text-muted">Phase</div>
          <div className="text-body font-semibold">
            {inStaggerWindow ? (
              <span className="text-warning">
                Stagger: Wave {wavesRun}/{primaryWaveSchedule.waves.length}
              </span>
            ) : primaryEnded ? (
              <span className="text-muted">Primary ended</span>
            ) : (
              <span className="text-primary">Pre-stagger projection</span>
            )}
          </div>
        </div>
      </div>

      {/* Phase 4 — TierSelector chip strip at the top of the content area
          (US-only per D2; Senate/Gov/House are non-clickable placeholders
          per D3). The Calendar + CarveUpPanel grid sits below the tier strip;
          map clicks update the same selection via the shared `?state=` URL
          param so map and calendar stay in sync per the §"Acceptance" rule. */}
      <div className="mb-4">
        <PrimaryShellClient
          viewModel={primaryViewModel}
          selectedStateId={selectedStateId}
          partyColor={partyColor}
          countryId="US"
          winnerColorByState={winnerColorByState}
          partyIdForDetailLinks={partyId}
          turnsToEnd={displayTurnsToEnd}
        />
      </div>

      {nextWave && (
        <div className="mb-4 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-body">
          <span className="font-semibold text-warning">Next wave:</span> {nextWave.label} -{" "}
          {nextWave.states.join(", ")}
        </div>
      )}

      {candidates.length === 0 && (
        <div className="mb-4 rounded-xl border border-dashed border-card-border p-6 sm:p-8 text-center">
          <p className="text-body font-medium text-foreground">
            No candidates have entered this primary yet.
          </p>
          <p className="mt-2 text-body-sm text-muted">
            The calendar, map, and standings will populate once candidates file into the race.
          </p>
          <Link
            href={`/elections/${election._id.toString()}`}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Open the race page to enter →
          </Link>
        </div>
      )}

      {detail.viewerCampaign && (
        <div className="mb-4">
          <PrimaryCampaignControls
            electionId={election._id.toString()}
            {...detail.viewerCampaign}
          />
        </div>
      )}

      {countryHasFeature("usUi", viewerChar?.countryId) && (
        <div className="mb-4 rounded-xl border border-card-border bg-card p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="text-body-lg font-semibold">Campaign presence</h3>
              <p className="mt-1 text-body-sm text-muted">
                Per-state infrastructure you build across cycles. Maxing a state is +25% primary
                vote weight there, independent of party-wide org.
              </p>
            </div>
            <Link
              href={`/elections/${election._id.toString()}#state-org`}
              className="inline-flex shrink-0 items-center justify-center rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Open builder
            </Link>
          </div>
        </div>
      )}

      <PrimaryMapWithLinks
        partyId={partyId}
        stateData={stateData}
        waveHighlight={nextWave?.states}
        header={
          <div className="flex flex-wrap items-center gap-4 px-2">
            <span className="text-body-sm font-medium text-muted">Delegate leaders:</span>
            {standings.slice(0, 4).map((s, i) => (
              <div key={s.candidate._id.toString()} className="flex items-center gap-2">
                <span
                  className="inline-block h-3 w-3 rounded-sm"
                  style={{ backgroundColor: colorForCandidate(s.candidate._id.toString()) }}
                />
                <span
                  className={`text-body font-medium ${i === 0 ? "text-foreground" : "text-muted"}`}
                >
                  {s.candidate.characterName}:{" "}
                  <span className="tabular-nums">{formatCount(s.projectedDelegates)}</span>
                  {s.awardedDelegates > 0 && (
                    <span className="ml-1 text-body-sm text-muted">
                      ({formatCount(s.awardedDelegates)} awarded)
                    </span>
                  )}
                  {i === 0 && standings.length > 1 && (
                    <span className="ml-1 text-body-sm font-medium text-success">(leading)</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        }
        footer={
          <div className="rounded-xl border border-card-border bg-card p-4">
            <h3 className="mb-2 text-body-lg font-semibold text-foreground">Map legend</h3>
            <div className="mb-2 flex flex-wrap gap-3 text-body-sm">
              {standings.map((s) => (
                <span key={s.candidate._id.toString()} className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-3 w-3 rounded-sm"
                    style={{ backgroundColor: colorForCandidate(s.candidate._id.toString()) }}
                  />
                  <span className="text-muted">{s.candidate.characterName}</span>
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-4 text-body-sm text-muted">
              <span className="flex items-center gap-2">
                <span className="inline-block h-3 w-3 rounded-sm bg-foreground/70" />
                Solid — state voted
              </span>
              <span className="flex items-center gap-2">
                <span className="inline-block h-3 w-3 rounded-sm bg-foreground/70 opacity-70" />
                Translucent — projected leader (state has not voted yet)
              </span>
              <span className="flex items-center gap-2">
                <span className="inline-block h-3 w-3 rounded-sm border border-card-border bg-card-elevated" />
                No projection available
              </span>
            </div>
            <p className="mt-3 text-body-sm text-muted/70">
              Use the <strong>Leader</strong>/<strong>Delegates</strong> toggle above to switch
              between projected/actual winners and per-state delegate counts. Delegates mode uses
              the same state-by-state allocation math shown above; once a state votes, its awarded
              delegates lock in while the remaining states keep projecting forward through the final{" "}
              {primaryWaveSchedule.windowTurns} turns.
            </p>
          </div>
        }
      />

      {candidates.length > 0 && (
        <div className="mt-6 rounded-xl border border-card-border bg-card overflow-hidden">
          <div className="px-4 py-2.5 border-b border-card-border bg-background text-body font-semibold text-foreground">
            Standings
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-body">
              <thead>
                <tr className="border-b border-card-border bg-background text-left text-body font-semibold text-foreground">
                  <th className="px-3 py-2">Rank</th>
                  <th className="px-3 py-2">Candidate</th>
                  <th className="px-3 py-2 text-right">Projected delegates</th>
                  <th className="px-3 py-2 text-right">Awarded</th>
                  <th
                    className="px-3 py-2 text-right"
                    title="National vote share: projected or actual votes across every state, divided by the total. Every state-level vote percentage adds up to this."
                  >
                    Vote share
                  </th>
                  <th
                    className="px-3 py-2 text-right"
                    title="Delegate share: projected delegates divided by total delegates. Differs from vote share when winner-take-all states give every delegate to a narrow leader."
                  >
                    Delegate share
                  </th>
                  <th className="px-3 py-2 text-right">
                    <GlossaryTerm term="favorability" label="Favorability" />
                  </th>
                  <th className="px-3 py-2 text-right">
                    <GlossaryTerm term="NPI" label="Natl influence" />
                  </th>
                  <th className="px-3 py-2 text-right">Endorsed</th>
                  <th className="px-3 py-2">Campaigning in</th>
                  {viewerIsLoggedInWithCharacter && viewerInParty && (
                    <th className="px-3 py-2 text-right">Endorse</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border">
                {standings.map((s, i) => {
                  const delegateShare = formatPercent(s.nationalDelegateSharePct, 1);
                  const voteShare = formatPercent(s.nationalVoteSharePct, 1);
                  return (
                    <tr key={s.candidate._id.toString()} className="hover:bg-card-elevated/40">
                      <td className="px-3 py-2.5">
                        <span
                          className={`tabular-nums font-medium ${i === 0 ? "text-warning" : "text-muted"}`}
                        >
                          {i + 1}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <Link
                          href={
                            s.candidate.isNPP
                              ? `/politicians/npp/${s.candidate.nppId}`
                              : `/character/${s.candidate.characterId}`
                          }
                          className="font-semibold hover:text-primary transition-colors"
                        >
                          {s.candidate.characterName}
                        </Link>
                        {s.candidate.isNPP && (
                          <span className="ml-2 rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-body-sm text-primary">
                            <NppAbbr />
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-semibold">
                        {formatCount(s.projectedDelegates)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted">
                        {s.awardedDelegates > 0 ? formatCount(s.awardedDelegates) : "0"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted">
                        {voteShare}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted">
                        {delegateShare}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted">
                        {s.favorability != null ? formatPercent(s.favorability, 1) : "-"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted">
                        {s.nationalInfluence != null
                          ? formatCount(Math.round(s.nationalInfluence))
                          : "-"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted">
                        {s.endorsements > 0 ? (
                          <details className="group relative inline-block text-left">
                            <summary
                              style={{ color: partyColor }}
                              className="cursor-pointer list-none font-medium"
                              title="Show endorsers"
                            >
                              {s.endorsements}
                            </summary>
                            <div className="absolute right-0 z-20 mt-1 min-w-40 rounded border border-card-border bg-card-elevated p-2 text-body-sm text-foreground shadow-lg">
                              <p className="mb-1 font-semibold">Endorsed by</p>
                              <ul className="space-y-0.5">
                                {s.endorsementNames.map((name, index) => (
                                  <li key={`${name}-${index}`}>{name}</li>
                                ))}
                              </ul>
                            </div>
                          </details>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {s.campaignState ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-body-sm font-medium text-warning">
                            <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                            {s.campaignState}
                          </span>
                        ) : (
                          <span className="text-body-sm text-muted">-</span>
                        )}
                      </td>
                      {viewerIsLoggedInWithCharacter && viewerInParty && (
                        <td className="px-3 py-2.5 text-right">
                          <EndorseButton
                            electionId={election._id.toString()}
                            candidateId={s.candidate._id.toString()}
                            alreadyEndorsed={
                              viewerEndorsedCandidateId === s.candidate._id.toString()
                            }
                            viewerEndorsedCandidateId={viewerEndorsedCandidateId}
                            partyColor={partyColor}
                            canEndorse={
                              viewerChar !== null &&
                              // Can't endorse yourself
                              !(
                                !s.candidate.isNPP &&
                                s.candidate.characterId &&
                                viewerChar._id.toString() === s.candidate.characterId.toString()
                              )
                            }
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Projected delegate race — stacked bar. Only shown when there's an
          active candidate roster; the bar is meaningless on an empty
          primary and would render as just the threshold marker on a black
          background. */}
      {candidates.length > 0 && (
        <div className="mt-6 rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-body-lg font-semibold text-foreground">Projected delegate race</h3>
            <span className="text-body-sm text-muted">
              {formatCount(majorityThreshold)} to clinch · {formatCount(totalDelegates)} total
            </span>
          </div>
          <div className="relative h-10 rounded-lg overflow-hidden border border-card-border bg-background flex">
            {standings.map((s) => {
              const pct = totalDelegates > 0 ? (s.projectedDelegates / totalDelegates) * 100 : 0;
              if (pct === 0) return null;
              const color = colorForCandidate(s.candidate._id.toString());
              return (
                <div
                  key={s.candidate._id.toString()}
                  className="h-full flex items-center justify-center"
                  style={{ width: `${pct}%`, backgroundColor: color }}
                  title={`${s.candidate.characterName}: ${formatCount(s.projectedDelegates)} projected delegates`}
                >
                  {pct > 6 && (
                    <span className="text-primary-foreground font-bold text-body-sm tabular-nums drop-shadow">
                      {formatCount(s.projectedDelegates)}
                    </span>
                  )}
                </div>
              );
            })}
            {/* Majority threshold marker */}
            {totalDelegates > 0 && (
              <div
                className="absolute top-0 bottom-0 w-px bg-foreground/50 pointer-events-none"
                style={{ left: `${(majorityThreshold / totalDelegates) * 100}%` }}
              >
                <div className="absolute top-0.5 left-1 text-body-sm font-bold text-foreground/80 whitespace-nowrap">
                  {formatCount(majorityThreshold)}
                </div>
              </div>
            )}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1">
            {standings.map((s) => (
              <div key={s.candidate._id.toString()} className="flex items-center gap-1.5">
                <div
                  className="h-3 w-3 rounded-sm shrink-0"
                  style={{ backgroundColor: colorForCandidate(s.candidate._id.toString()) }}
                />
                <span className="text-body-sm font-medium text-foreground">
                  {s.candidate.characterName}
                </span>
                <span
                  className="text-body-sm tabular-nums font-bold"
                  style={{ color: colorForCandidate(s.candidate._id.toString()) }}
                >
                  {formatCount(s.projectedDelegates)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* The old "Primary schedule" panel was removed — the PrimaryCalendar
          at the top of the page (rendered by PrimaryShellClient) covers
          the same data with the per-wave T-X label, voted/upcoming chips,
          and party-color accent. Keeping both surfaces in sync was just
          duplication. */}
    </div>
  );
}
