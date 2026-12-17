"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useBlendGround } from "@/components/blend/useBlendGround";
import { useEffect, useMemo, useState } from "react";
import { BLEND, BLEND_CONTAINER, FONT, BLEND_LABEL } from "@/components/blend/tokens";
import { BlendSection } from "@/components/blend/BlendShell";
import type { ElectionDetail } from "../components/ElectionDetailTypes";
import { PresidentialStage, presidentialTitle } from "./PresidentialStage";
import { StageField, candidateLinks } from "./StageField";
import { CollegeSnake, snakeCandidates } from "./presMap/CollegeSnake";
import { PresidentialBallotBreakdown } from "../results/components/PresidentialBallotBreakdown";
import { applyDataView } from "./presMap/dataViews";
import type { CountySource } from "./presMap/countyStore";
import { replayFrame, replayTurns } from "./replay/replayModel";
import { ReplayControls, ReplayStart, type ReplayView } from "./replay/ReplayControls";
import { PresidentialMap } from "./presMap/PresidentialMap";
import { buildPresMapModel, presMapModelFromTiles } from "./presMap/presMapModel";
import type { ElectionResultsResponse } from "@/lib/elections/liveResults/types";
import {
  buildResultsBlendViewModel,
  type ResultsBlendVM,
  type ResultsRail,
  type ResultsRoute,
  type StateSortKey,
} from "./resultsBlendViewModel";
import { ContingentHouseVotePanel } from "../components/ContingentHouseVotePanel";
import { ContingentResolutionPendingBanner } from "../components/ContingentResolutionPendingBanner";
import { PresidentialWinnerBanner } from "../components/PresidentialWinnerBanner";
import {
  collegeSizeFromEvByState,
  electoralMajorityFor,
  PRESIDENTIAL_EV_NEEDED,
  resolvePresidentialWinnerCandidateId,
} from "@/lib/elections/presidentialResolutionDisplay";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

export interface ResultsBlendViewProps {
  data: ElectionResultsResponse;
  route: ResultsRoute;
  /** The race payload, for the national map. Without it the stage shows the tile board. */
  election?: ElectionDetail;
  /** Desktop stage headline; defaults to "The <year> Presidential Election". */
  stageTitle?: string;
  /** Previous / next cycle links for the top of the stage's left rail. */
  stageNav?: React.ReactNode;
  /** A state to open on arrival (`?state=OH`). */
  initialFocus?: string | null;
}

/**
 * What the concluded page says about how the race was settled: the notice that
 * a contingent ballot or the swearing-in is still to finish, and the winner's
 * banner once a President is named. Both read the race payload, so they appear
 * only where the page was given one.
 */
export function ResolutionBanners({
  election,
  colorMap,
}: {
  election: ElectionDetail;
  colorMap: Map<string, string>;
}) {
  const tally = election.generalVotes;
  if (!election.isEnded || !tally) return null;
  const college = collegeSizeFromEvByState(tally.evByState);
  const winnerId = resolvePresidentialWinnerCandidateId(
    tally.electoralVotesByCandidate,
    tally.resolutionMode,
    tally.contingentResult,
    college > 0 ? electoralMajorityFor(college) : PRESIDENTIAL_EV_NEEDED
  );
  const winner = winnerId ? (election.allCandidates.find((c) => c.id === winnerId) ?? null) : null;
  const pending = Boolean(tally.contingentResolutionPending || tally.executiveSeatingPending);
  if (!winner && !pending) return null;

  const grandTotal = Object.values(tally.totalVotes ?? {}).reduce((a, b) => a + b, 0);
  return (
    <div style={{ background: BLEND.page }}>
      <div className={BLEND_CONTAINER}>
        <div className="space-y-4 py-4">
          {pending && !winner ? (
            <ContingentResolutionPendingBanner
              phase={
                tally.executiveSeatingPending && !tally.contingentResolutionPending
                  ? "seating"
                  : "ballot"
              }
            />
          ) : null}
          {winner && tally.electoralVotesByCandidate ? (
            <PresidentialWinnerBanner
              winner={winner}
              winnerColor={colorMap.get(winner.id) ?? winner.partyColor}
              electoralVotes={tally.electoralVotesByCandidate}
              popularVotePct={
                grandTotal > 0 ? ((tally.totalVotes?.[winner.id] ?? 0) / grandTotal) * 100 : 0
              }
              resolutionMode={tally.resolutionMode}
              contingentResult={tally.contingentResult}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function EvBar({ vm, height }: { vm: ResultsBlendVM; height: number }) {
  return (
    <>
      <div style={{ position: "relative", height, display: "flex", background: BLEND.track }}>
        {vm.evSegments.map((s) => (
          <div
            key={s.id}
            style={{
              width: `${s.widthPct.toFixed(2)}%`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
              background: s.color,
              color: "#fff",
              fontFamily: FONT.mono,
              fontWeight: 700,
              fontSize: 12,
            }}
          >
            {s.label}
          </div>
        ))}
        <div style={{ flex: 1 }} />
        <div
          style={{
            position: "absolute",
            top: -5,
            bottom: -5,
            left: `${vm.thresholdPct.toFixed(2)}%`,
            width: 1,
            background: BLEND.ink,
          }}
        />
      </div>
      <div
        style={{
          marginTop: 8,
          display: "flex",
          justifyContent: "space-between",
          fontFamily: FONT.mono,
          fontSize: 12,
          letterSpacing: ".1em",
          color: BLEND.mutedDimmer,
        }}
      >
        <span>0</span>
        <span>{vm.threshold} TO WIN</span>
        <span>{vm.totalEv}</span>
      </div>
    </>
  );
}

function TileBoard({ vm, columns }: { vm: ResultsBlendVM; columns: number }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${columns}, 1fr)`, gap: 4 }}>
      {vm.tiles.map((t) => (
        <div
          key={t.stateId}
          title={t.title}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 1,
            aspectRatio: "1",
            color: t.ink,
            background: t.background,
          }}
        >
          <span style={{ fontFamily: FONT.mono, fontSize: 12, fontWeight: 700 }}>
            {displayCanadianRegionCode(t.stateId)}
          </span>
          <span style={{ fontFamily: FONT.mono, fontSize: 12, opacity: 0.75 }}>{t.ev}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * The final standing of every ticket: electoral votes, share and raw votes.
 *
 * Rendered without a heading so each layout supplies its own. It appears in
 * both trees because the desktop rail is `hidden lg:block`, and a rail-only
 * version meant the actual result of the election was unreadable on a phone.
 */
function TicketRows({ vm }: { vm: ResultsBlendVM }) {
  return (
    <>
      {vm.tickets.map((c) => (
        <div key={c.id} style={{ padding: "12px 0", borderBottom: "1px solid rgba(34,34,47,.7)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <i style={{ width: 12, height: 12, display: "block", background: c.color }} />
            <span
              style={{
                flex: 1,
                minWidth: 0,
                fontFamily: FONT.sans,
                fontSize: 14,
                fontWeight: 600,
              }}
            >
              {c.name}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 14 }}>{c.ev}</span>
            {c.isWinner ? <span style={{ color: BLEND.gold }}>★</span> : null}
          </div>
          <div style={{ marginTop: 7, height: 4, background: BLEND.trackAlt }}>
            <i
              style={{
                display: "block",
                height: "100%",
                width: `${c.sharePct}%`,
                background: c.color,
              }}
            />
          </div>
          <div
            style={{
              marginTop: 5,
              display: "flex",
              justifyContent: "space-between",
              fontFamily: FONT.mono,
              fontSize: 12,
              color: BLEND.mutedDim,
            }}
          >
            <span>{c.pct}%</span>
            <span>{c.votes}</span>
          </div>
        </div>
      ))}
    </>
  );
}

/** The states that decided it, tightest first. */
function ClosestRows({ vm }: { vm: ResultsBlendVM }) {
  if (vm.closest.length === 0) return null;
  return (
    <>
      {vm.closest.map((s) => (
        <div
          key={s.name}
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 10,
            padding: "10px 0",
            borderBottom: "1px solid rgba(34,34,47,.7)",
          }}
        >
          <span style={{ fontFamily: FONT.sans, fontSize: 14 }}>{s.name}</span>
          <span style={{ fontFamily: FONT.mono, fontSize: 12, color: s.color }}>{s.margin}</span>
        </div>
      ))}
    </>
  );
}

/** The Blend results screen: serves the concluded page and the live dashboard. */
export function ResultsBlendView({
  data,
  route,
  election,
  stageTitle = presidentialTitle(data.election.electionYear),
  stageNav,
  initialFocus,
}: ResultsBlendViewProps) {
  const [focus, setFocus] = useState<{ stateId: string; nonce: number } | null>(
    initialFocus ? { stateId: initialFocus, nonce: 0 } : null
  );
  // The stage shows every section at once.
  const rail: ResultsRail = "overview";
  const [sortBy, setSortBy] = useState<StateSortKey>("ev");
  const [sortDesc, setSortDesc] = useState(true);
  const ground = useBlendGround();

  const vm = useMemo(
    () => buildResultsBlendViewModel({ data, route, rail, sortBy, sortDesc, ground }),
    [data, route, rail, sortBy, sortDesc, ground]
  );

  // The full model (shares, trend, county drill-down) where the race payload
  // has a per-state tally; the results tiles fill any state it skips, such as
  // every state of a single-ticket race.
  const mapModel = useMemo(() => {
    const base = presMapModelFromTiles(vm.tiles);
    if (!election) return base;
    const full = buildPresMapModel(election, ground);
    return { ...full, states: { ...base.states, ...full.states } };
  }, [election, vm.tiles, ground]);

  // Race replay: the concluded race week by week, from the payload's per-state
  // snapshots. Null while showing the final result.
  const replayTurnList = useMemo(() => (election ? replayTurns(election) : []), [election]);
  const canReplay = countryHasFeature("usUi", data.election.countryId) && replayTurnList.length > 1;
  const [replay, setReplay] = useState<{
    index: number;
    playing: boolean;
    view: ReplayView;
  } | null>(null);
  const replayTurn = replay
    ? replayTurnList[Math.min(replay.index, replayTurnList.length - 1)]
    : null;
  const frame = useMemo(
    () => (election && replayTurn != null ? replayFrame(election, replayTurn) : null),
    [election, replayTurn]
  );
  const frameModel = useMemo(() => {
    if (!frame || !replay) return null;
    const model = buildPresMapModel(frame.election, ground);
    // Electoral view: each state flat in whoever led it that week. Popular
    // vote: shaded by margin, as on election night.
    return replay.view === "ev" ? applyDataView(model, "winner", ground, null) : model;
  }, [frame, replay, ground]);
  const replaySource = useMemo<CountySource | undefined>(
    () =>
      replayTurn != null
        ? {
            id: `turn:${replayTurn}`,
            url: (stateId: string) =>
              `/api/elections/${data.election.id}/state/${stateId}/subdivision-results?turn=${replayTurn}`,
          }
        : undefined,
    [replayTurn, data.election.id]
  );
  const playing = replay?.playing ?? false;
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setReplay((r) => {
        if (!r) return r;
        if (r.index >= replayTurnList.length - 1) return { ...r, playing: false };
        return { ...r, index: r.index + 1 };
      });
    }, 1100);
    return () => window.clearInterval(id);
  }, [playing, replayTurnList.length]);
  const shownModel = frameModel ?? mapModel;
  const snakePair = snakeCandidates(mapModel) ?? [];

  // Repeat click on the active column flips direction, matching ResultsTable.
  const sort = (col: StateSortKey) => {
    if (sortBy === col) setSortDesc((d) => !d);
    else {
      setSortBy(col);
      setSortDesc(true);
    }
  };

  const headStyle = (active: boolean, right = false): React.CSSProperties => ({
    ...BLEND_LABEL,
    cursor: "pointer",
    textAlign: right ? "right" : "left",
    background: "none",
    border: 0,
    padding: 0,
  });

  const stateRows = (
    <>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 62px 140px 82px 90px",
          gap: 14,
          paddingBottom: 9,
          borderBottom: `1px solid ${BLEND.hairlineStrong}`,
        }}
      >
        <button type="button" onClick={() => sort("state")} style={headStyle(sortBy === "state")}>
          {displayCanadianRegionCode(vm.sortLabels.state)}
        </button>
        <button type="button" onClick={() => sort("ev")} style={headStyle(sortBy === "ev", true)}>
          {vm.sortLabels.ev}
        </button>
        <span style={{ ...headStyle(false), cursor: "default" }}>Winner</span>
        <button
          type="button"
          onClick={() => sort("margin")}
          style={headStyle(sortBy === "margin", true)}
        >
          {vm.sortLabels.margin}
        </button>
        <span style={{ ...headStyle(false, true), cursor: "default" }}>Votes</span>
      </div>
      {vm.states.map((s) => (
        <div
          key={s.id}
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 62px 140px 82px 90px",
            gap: 14,
            alignItems: "baseline",
            padding: "12px 0",
            borderBottom: "1px solid rgba(42,42,61,.6)",
          }}
        >
          <span style={{ fontFamily: FONT.sans, fontSize: 16, fontWeight: 600 }}>{s.name}</span>
          <span
            style={{ textAlign: "right", fontFamily: FONT.mono, fontSize: 12, color: BLEND.muted }}
          >
            {s.ev} EV
          </span>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              fontFamily: FONT.sans,
              fontSize: 14,
              color: BLEND.muted,
            }}
          >
            <i style={{ width: 8, height: 8, display: "block", background: s.dot }} />
            {s.winner}
          </span>
          <span
            style={{
              textAlign: "right",
              fontFamily: FONT.mono,
              fontSize: 12,
              color: s.marginColor,
            }}
          >
            {s.winner === "Not reporting" ? "—" : `+${s.marginPct}%`}
          </span>
          <span
            style={{
              textAlign: "right",
              fontFamily: FONT.mono,
              fontSize: 12,
              color: BLEND.mutedDim,
            }}
          >
            {s.votes}
          </span>
        </div>
      ))}
    </>
  );

  return (
    <>
      {route === "concluded" && election ? (
        <ResolutionBanners
          election={election}
          colorMap={new Map(data.candidates.map((c) => [c.id, c.partyColor]))}
        />
      ) : null}
      {/* One instance above both layouts; the panel renders only for a deadlocked House. */}
      {data.summary.contingentHouseVote ? (
        <div style={{ background: BLEND.page }}>
          <div className={BLEND_CONTAINER}>
            <ContingentHouseVotePanel
              electionId={data.election.id}
              colorMap={new Map(data.candidates.map((c) => [c.id, c.partyColor]))}
            />
          </div>
        </div>
      ) : null}
      {/* The map stage, then the state-by-state table. */}
      <div>
        <PresidentialStage
          title={stageTitle}
          kicker={
            <>
              {vm.routeChip}
              <span style={{ marginLeft: 12, color: BLEND.positive }}>{vm.certifiedText}</span>
            </>
          }
          deck={vm.winnerName ? vm.winnerLine : undefined}
          nav={stageNav}
          left={
            <>
              <div style={{ ...BLEND_LABEL, color: BLEND.gold }}>{vm.eyebrow}</div>
              <div
                style={{
                  marginTop: 6,
                  fontSize: 30,
                  lineHeight: 1.05,
                  fontWeight: 600,
                  letterSpacing: "-0.02em",
                }}
              >
                {vm.winnerName ?? "Counting"}
              </div>
              <div style={{ marginTop: 18 }}>
                <EvBar vm={vm} height={28} />
              </div>
              <div style={{ marginTop: 22 }}>
                {election ? (
                  <StageField
                    title={route === "concluded" ? "Final tickets" : "Tickets"}
                    countryId={data.election.countryId}
                    rows={vm.tickets.map((t) => {
                      const c =
                        election.allCandidates.find((x) => x.id === t.id) ??
                        election.allCandidates.find((x) => x.characterName === t.name);
                      return {
                        id: t.id,
                        name: t.name,
                        ...candidateLinks(c, data.election),
                        partyName: t.party,
                        color: t.color,
                        figure: `${t.ev} EV`,
                        sub: `${t.pct}% · ${t.votes}`,
                        isWinner: t.isWinner,
                        isYou: c?.isYou,
                      };
                    })}
                  />
                ) : (
                  <>
                    <div style={BLEND_LABEL}>
                      {route === "concluded" ? "Final tickets" : "Tickets"}
                    </div>
                    <TicketRows vm={vm} />
                  </>
                )}
              </div>
              {vm.closest.length > 0 ? (
                <div
                  style={{
                    marginTop: 20,
                    paddingTop: 18,
                    borderTop: `1px solid ${BLEND.hairline}`,
                  }}
                >
                  <div style={BLEND_LABEL}>Closest states</div>
                  <ClosestRows vm={vm} />
                </div>
              ) : null}
            </>
          }
          map={
            <PresidentialMap
              variant="stage"
              model={shownModel}
              electionId={data.election.id}
              countryId={data.election.countryId}
              turn={null}
              countySource={replaySource}
              focusRequest={focus}
            />
          }
          strip={
            countryHasFeature("usUi", data.election.countryId) ? (
              <>
                {replay && frame ? (
                  <ReplayControls
                    frame={frame}
                    index={replay.index}
                    playing={replay.playing}
                    view={replay.view}
                    candidates={snakePair}
                    onIndex={(index) => setReplay((r) => (r ? { ...r, index } : r))}
                    onPlaying={(p) => setReplay((r) => (r ? { ...r, playing: p } : r))}
                    onView={(view) => setReplay((r) => (r ? { ...r, view } : r))}
                    onExit={() => setReplay(null)}
                  />
                ) : canReplay ? (
                  <ReplayStart
                    weeks={replayTurnList.length}
                    onStart={() => setReplay({ index: 0, playing: true, view: "ev" })}
                  />
                ) : null}
                <CollegeSnake
                  model={shownModel}
                  threshold={vm.threshold}
                  onSelect={(stateId) => setFocus({ stateId, nonce: Date.now() })}
                />
              </>
            ) : null
          }
          squares={<TileBoard vm={vm} columns={11} />}
        />

        <div className={BLEND_CONTAINER} style={{ background: BLEND.page }}>
          <PresidentialBallotBreakdown data={data} />
          <BlendSection title={route === "concluded" ? "State by state" : "Returns"} ruled={false}>
            <div className="hidden lg:block">{stateRows}</div>
            <div className="lg:hidden">
              {vm.states.map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "11px 0",
                    borderBottom: "1px solid rgba(42,42,61,.6)",
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <i style={{ width: 8, height: 8, display: "block", background: s.dot }} />
                    <span style={{ fontFamily: FONT.sans, fontSize: 14, fontWeight: 600 }}>
                      {s.name}
                    </span>
                  </span>
                  <span style={{ fontFamily: FONT.mono, fontSize: 12, color: s.marginColor }}>
                    {s.winner === "Not reporting" ? "—" : `+${s.marginPct}%`} · {s.ev} EV
                  </span>
                </div>
              ))}
            </div>
          </BlendSection>
        </div>
      </div>
    </>
  );
}
