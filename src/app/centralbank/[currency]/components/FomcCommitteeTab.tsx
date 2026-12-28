"use client";

import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";
import { canNominateForFomcSeat } from "@/lib/centralBank/rules/fomcSeatSchedule";

import { InlineError } from "@/components/ui/InlineError";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { PlayerSelector } from "@/components/PlayerSelector";
import { NppNomineePicker } from "@/components/politics/NppNomineePicker";
import { CentralBankSection } from "./CentralBankSection";
import { apiErrorText } from "@/lib/errors/catalog";
import { widenedCapSentence, type RateLimits } from "@/lib/centralBank/rateLimits";

interface BoardSeat {
  seatId: string;
  isChair: boolean;
  occupantType: "player" | "npp" | "vacant";
  name: string;
  alignment: "hawk" | "dove";
  termExpiresAtTurn: number | null;
}

interface MeetingState {
  motion: "hike" | "cut" | "hold";
  proposedDelta: number;
  playerVoteDeadline: string;
  resolvesOnTurn: number;
  agree: number;
  disagree: number;
  abstain?: number;
  needed: number;
  viewerHasVoted: boolean;
  viewerCanVote: boolean;
}

interface ResolvedMeeting {
  motion: "hike" | "cut" | "hold";
  proposedDelta: number;
  result: "passed" | "failed" | undefined;
  executionOutcome?: "applied" | "blocked" | "not-required";
  executionBlockedReason?: string;
  openedAtTurn: number;
  resolvedAtTurn: number | null;
  agree: number;
  disagree: number;
  abstain: number;
}

interface NominationState {
  id: string;
  seatId: string;
  seatLabel: string;
  makeChair: boolean;
  nomineeName: string;
  occupantType: "player" | "npp";
  status?: string;
  effectiveTurn?: number | null;
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  votingEndsOnTurn: number | null;
  viewerHasVoted: boolean;
}

interface GovernanceAction {
  action: string;
  allowed: boolean;
  reason?: string;
  deadlineTurn?: number;
  nextDeadline?: number;
}

interface GovernanceState {
  institutionId: string;
  currency: string;
  memberCountryIds: string[];
  viewerRole: string;
  allowedActions: GovernanceAction[];
  nextDeadline: { turn: number; kind: string } | null;
  normalizedRateChoices: number[];
  primeRateOnGrid: number;
  rateLimits?: RateLimits;
}

interface CommitteeState {
  hasCommittee: boolean;
  fomcEnabled?: boolean;
  governance?: GovernanceState | null;
  primeRate: number;
  rateChangesThisTerm: number;
  rateChangesPerTerm: number;
  currentTurn?: number;
  nextMeetingAtTurn?: number | null;
  termEndsAtTurn?: number | null;
  /** Votes needed to carry a motion: strict majority of seated governors. */
  majorityNeeded?: number;
  meetingHistory?: ResolvedMeeting[];
  canNominate: boolean;
  viewerIsSenator?: boolean;
  nominations?: NominationState[];
  viewerSeatId: string | null;
  board: BoardSeat[];
  meeting: MeetingState | null;
}

const MOTION_LABEL: Record<string, string> = { hike: "Raise rate", cut: "Cut rate", hold: "Hold" };

function formatUtcDeadline(value: string): string | null {
  const deadline = new Date(value);
  if (Number.isNaN(deadline.getTime())) return null;
  const day = String(deadline.getUTCDate()).padStart(2, "0");
  const month = deadline.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  const hour = String(deadline.getUTCHours()).padStart(2, "0");
  const minute = String(deadline.getUTCMinutes()).padStart(2, "0");
  return `${day} ${month} ${deadline.getUTCFullYear()}, ${hour}:${minute} UTC`;
}

function AlignmentLabel({ alignment }: { alignment: "hawk" | "dove" }) {
  return <span className="text-body-sm text-muted">{alignment === "hawk" ? "Hawk" : "Dove"}</span>;
}

export function FomcCommitteeTab({ countryId }: { countryId: CountryId }) {
  const t = useTranslations("centralBank");
  const code = countryId.toLowerCase();
  const [state, setState] = useState<CommitteeState | null>(null);
  const [loading, setLoading] = useState(true);
  const [voting, setVoting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nomSeatId, setNomSeatId] = useState<string>("");
  const [nomAlignment, setNomAlignment] = useState<"hawk" | "dove">("hawk");
  const [nomMakeChair, setNomMakeChair] = useState(false);
  const [nomStatus, setNomStatus] = useState<string | null>(null);
  const [nppNomState, setNppNomState] = useState<{
    mode: "character" | "npp";
    npps: Array<{ _id: string; name: string; party: string; homeState: string }>;
    selectedId: string | null;
  }>({ mode: "character", npps: [], selectedId: null });
  const [motionChoice, setMotionChoice] = useState<"hike" | "cut" | "hold">("hold");
  const [motionSize, setMotionSize] = useState<string>("0.25");
  const [motionStatus, setMotionStatus] = useState<string | null>(null);
  const [motionError, setMotionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/country/${code}/fomc`, { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load committee");
      setState(await res.json());
    } catch {
      setError("Could not load the committee.");
    } finally {
      setLoading(false);
    }
  }, [code]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!state?.canNominate || nppNomState.mode !== "npp" || nppNomState.npps.length > 0) return;
    fetch(`/api/whitehouse/cabinet/characters?country=${encodeURIComponent(countryId)}`)
      .then((res) => (res.ok ? res.json() : { npps: [] }))
      .then(
        (json: { npps?: Array<{ _id: string; name: string; party: string; homeState: string }> }) =>
          setNppNomState((prev) => ({ ...prev, npps: json.npps ?? [] }))
      )
      .catch(() => setNppNomState((prev) => ({ ...prev, npps: [] })));
  }, [state?.canNominate, nppNomState.mode, nppNomState.npps.length, countryId]);

  const castVote = useCallback(
    async (vote: "hike" | "cut" | "hold") => {
      setVoting(true);
      setError(null);
      try {
        const res = await fetch(`/api/country/${code}/fomc/vote`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vote }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(apiErrorText(body, "Vote failed"));
        }
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Vote failed");
      } finally {
        setVoting(false);
      }
    },
    [code, load]
  );

  const tableMotion = useCallback(async () => {
    setVoting(true);
    setError(null);
    setMotionStatus(null);
    setMotionError(null);
    try {
      const size = Math.abs(Number(motionSize));
      const body =
        motionChoice === "hold"
          ? { motion: motionChoice }
          : { motion: motionChoice, delta: motionChoice === "hike" ? size : -size };
      const res = await fetch(`/api/country/${code}/fomc/motion`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(apiErrorText(err, "Could not table the motion"));
      }
      setMotionStatus("Your motion is on the table.");
      await load();
    } catch (e) {
      setMotionError(e instanceof Error ? e.message : "Could not table the motion");
    } finally {
      setVoting(false);
    }
  }, [code, motionChoice, motionSize, load]);

  const confirmVote = useCallback(
    async (nominationId: string, vote: "for" | "against" | "abstain") => {
      setVoting(true);
      setError(null);
      try {
        const res = await fetch(`/api/country/${code}/fomc/nominations/${nominationId}/vote`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vote }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(apiErrorText(body, "Vote failed"));
        }
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Vote failed");
      } finally {
        setVoting(false);
      }
    },
    [code, load]
  );

  const nominate = useCallback(
    async (nominee: { characterId?: string; nppId?: string }) => {
      const seatId = nomSeatId || state?.board[0]?.seatId;
      if (!seatId) return;
      setNomStatus(null);
      setError(null);
      try {
        const res = await fetch(`/api/country/${code}/fomc/nominate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            seatId,
            alignment: nomAlignment,
            makeChair: isFedChairCountry(countryId)
              ? state?.board.find((seat) => seat.seatId === seatId)?.isChair === true
              : nomMakeChair,
            ...(nominee.nppId
              ? { nomineeNppId: nominee.nppId }
              : { nomineeCharacterId: nominee.characterId }),
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(apiErrorText(body, "Nomination failed"));
        }
        setNomStatus("Nomination sent to the Senate for confirmation.");
        setNppNomState((prev) => ({ ...prev, selectedId: null }));
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Nomination failed");
      }
    },
    [code, countryId, nomSeatId, nomAlignment, nomMakeChair, state, load]
  );

  if (loading) return <p className="py-8 text-center text-body text-muted">Loading committee…</p>;
  if (!state?.hasCommittee)
    return (
      <p className="py-8 text-center text-body text-muted">
        This central bank does not have a rate committee.
      </p>
    );

  const fomcEnabled = state.fomcEnabled !== false;
  const { board, meeting } = state;
  const allNominations = state.nominations ?? [];
  const activeNominations = allNominations.filter((n) => !n.status || n.status === "active");
  const pendingNominationBySeat = new Map(allNominations.map((n) => [n.seatId, n]));
  const budgetLeft = state.rateChangesPerTerm - state.rateChangesThisTerm;
  const currentTurn = state.currentTurn ?? null;
  const vacantSeats = board.filter((s) => s.occupantType === "vacant").length;
  const seatedCount = board.length - vacantSeats;
  const majorityNeeded = state.majorityNeeded ?? Math.floor(seatedCount / 2) + 1;
  const turnsToNextSession =
    meeting === null && state.nextMeetingAtTurn != null && currentTurn != null
      ? Math.max(0, state.nextMeetingAtTurn - currentTurn)
      : null;
  const turnsToTermEnd =
    state.termEndsAtTurn != null && currentTurn != null
      ? Math.max(0, state.termEndsAtTurn - currentTurn)
      : null;

  const sessionLine =
    turnsToNextSession == null
      ? null
      : turnsToNextSession <= 0
        ? "The next session is due any turn now."
        : `The next session opens in ${turnsToNextSession} turn${turnsToNextSession === 1 ? "" : "s"} (one every 8 turns).`;
  const wallClockDeadline = meeting ? formatUtcDeadline(meeting.playerVoteDeadline) : null;
  // Eligibility comes from the server's governance contract, not from
  // re-deriving it client-side. Older payloads without governance fall back
  // to the meeting's viewer flags.
  const voteAction = state.governance?.allowedActions.find((a) => a.action === "cast_ballot");
  const canVote = voteAction ? voteAction.allowed : (meeting?.viewerCanVote ?? false);
  const voteReason = voteAction && !voteAction.allowed ? voteAction.reason : null;
  const governanceDeadline = state.governance?.nextDeadline ?? null;
  const motionAction = state.governance?.allowedActions.find((a) => a.action === "set_motion");
  const canSetMotion = motionAction?.allowed === true;
  const motionSizesFor = (choice: "hike" | "cut" | "hold") => {
    const limits = state.governance?.rateLimits;
    const max = limits ? (choice === "cut" ? limits.maxCut : limits.maxHike) : 1;
    const out: number[] = [];
    for (let v = 0.25; v <= max + 1e-9; v += 0.25) out.push(Math.round(v * 100) / 100);
    return out.length > 0 ? out : [0.25];
  };
  const motionSizes = motionSizesFor(motionChoice);
  const clampedMotionSize = motionSizes.some((v) => String(v) === motionSize)
    ? motionSize
    : String(motionSizes[motionSizes.length - 1] ?? 0.25);

  const handleMotionChoiceChange = (nextChoice: "hike" | "cut" | "hold") => {
    setMotionChoice(nextChoice);
    if (nextChoice !== "hold") {
      const nextSizes = motionSizesFor(nextChoice);
      const currentNum = Math.abs(Number(motionSize));
      if (!nextSizes.some((v) => Math.abs(v - currentNum) < 1e-9)) {
        const capped = nextSizes[nextSizes.length - 1] ?? 0.25;
        setMotionSize(String(capped));
      }
    }
  };

  return (
    <div className="space-y-8">
      {vacantSeats > 0 && (
        <div className="rounded-xl border border-error/30 bg-error/10 px-5 py-4">
          <h2 className="text-body font-semibold text-error">Board understaffed</h2>
          <p className="mt-1 text-body-sm text-foreground">
            {vacantSeats} of {board.length} board seats are vacant. Motions pass on a majority of
            votes cast ({majorityNeeded} vote{majorityNeeded === 1 ? "" : "s"} from seated governors
            clinches early). Vacant seats and abstentions do not block a motion. Fill open seats
            through presidential nomination and Senate confirmation.
            {state.canNominate && " Use the nominate panel below to fill them."}
          </p>
        </div>
      )}

      {/* Per-term budget + active meeting */}
      <CentralBankSection
        title="Federal Open Market Committee"
        meta={
          !fomcEnabled ? (
            <span className="block max-w-3xl">
              FOMC rate meetings are disabled. The Federal Chair sets the prime rate directly, and
              the usual cooldown between rate changes still applies.
            </span>
          ) : (
            <span className="block max-w-3xl">
              Motions pass on a majority of votes cast. Abstentions do not block a motion and the
              Chair breaks ties. {majorityNeeded} vote{majorityNeeded === 1 ? "" : "s"} clinches
              early. {budgetLeft} of {state.rateChangesPerTerm} rate changes remain this term.
              {budgetLeft <= 0 &&
                (turnsToTermEnd != null
                  ? ` The budget resets when the term ends in ${turnsToTermEnd} turn${turnsToTermEnd === 1 ? "" : "s"}.`
                  : " The budget resets when the term ends.")}
              {state.governance?.rateLimits && (
                <span className="mt-1 block">
                  Allowed range per motion: hike up to +
                  {state.governance.rateLimits.maxHike.toFixed(2)}pp, cut up to -
                  {state.governance.rateLimits.maxCut.toFixed(2)}pp.{" "}
                  {widenedCapSentence(state.governance.rateLimits)}
                </span>
              )}
            </span>
          )
        }
      >
        {!fomcEnabled ? (
          <div>
            <p className="text-body text-muted">
              Rate changes are set directly by the Federal Chair with the usual cooldown. The board
              remains available for nominations and Senate confirmations.
            </p>
          </div>
        ) : meeting ? (
          <div>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-body-lg font-semibold text-foreground">
                Motion: {MOTION_LABEL[meeting.motion]}
                {meeting.motion !== "hold" &&
                  ` (${meeting.proposedDelta > 0 ? "+" : ""}${meeting.proposedDelta.toFixed(2)}pp)`}
              </span>
              <span className="ml-auto text-body-sm tabular-nums text-muted">
                {meeting.agree} for / {meeting.disagree} against
                {typeof meeting.abstain === "number" ? ` / ${meeting.abstain} pending` : ""} ·{" "}
                {meeting.needed} clinches early
              </span>
            </div>

            <p className="mt-2 text-body-sm text-muted">
              Next deadline: turn {governanceDeadline?.turn ?? meeting.resolvesOnTurn}
              {wallClockDeadline ? ` or ${wallClockDeadline}` : ""}, whichever comes first. No-shows
              abstain without blocking the motion.
            </p>

            {canSetMotion && (
              <div className="mt-4 rounded-lg border border-card-border px-4 py-3">
                <p className="text-body-sm font-semibold text-foreground">Table your motion</p>
                <p className="mt-1 text-body-sm text-muted">
                  As chair you can replace or revise the motion before another governor votes.
                  Tabling a motion automatically records your vote for it.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <select
                    value={motionChoice}
                    disabled={voting}
                    onChange={(e) =>
                      handleMotionChoiceChange(e.target.value as "hike" | "cut" | "hold")
                    }
                    className="rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm text-foreground"
                    aria-label="Motion"
                  >
                    {(["hike", "cut", "hold"] as const).map((v) => (
                      <option key={v} value={v}>
                        {MOTION_LABEL[v]}
                      </option>
                    ))}
                  </select>
                  {motionChoice !== "hold" && (
                    <select
                      value={clampedMotionSize}
                      disabled={voting}
                      onChange={(e) => setMotionSize(e.target.value)}
                      className="rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm tabular-nums text-foreground"
                      aria-label="Rate change"
                    >
                      {motionSizes.map((v) => (
                        <option key={v} value={String(v)}>
                          {motionChoice === "hike" ? "+" : "-"}
                          {v.toFixed(2)}pp
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    disabled={voting}
                    onClick={() => void tableMotion()}
                    className="rounded-md border border-card-border px-3 py-1.5 text-body-sm font-semibold text-foreground transition-colors hover:bg-card-elevated disabled:opacity-50"
                  >
                    Table motion
                  </button>
                </div>
                <InlineError error={motionError} className="mt-2 text-body-sm text-error" />
                {motionStatus && <p className="mt-2 text-body-sm text-muted">{motionStatus}</p>}
              </div>
            )}
            {state.viewerSeatId && (
              <div className="mt-4">
                {meeting.viewerHasVoted ? (
                  <p className="text-body-sm text-muted">Your ballot is recorded.</p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-2">
                      {(["hike", "cut", "hold"] as const).map((v) => (
                        <button
                          key={v}
                          disabled={voting || !canVote}
                          onClick={() => castVote(v)}
                          className="rounded-md border border-card-border px-3 py-1.5 text-body-sm font-semibold text-foreground transition-colors hover:bg-card-elevated disabled:opacity-50"
                        >
                          {MOTION_LABEL[v]}
                        </button>
                      ))}
                    </div>
                    {voteReason && <p className="mt-2 text-body-sm text-muted">{voteReason}</p>}
                  </>
                )}
              </div>
            )}
          </div>
        ) : (
          <div>
            <p className="text-body text-muted">No meeting is currently in session.</p>
            {governanceDeadline ? (
              <p className="mt-1 text-body-sm text-muted">
                Next deadline: turn {governanceDeadline.turn} (next session opens
                {turnsToNextSession != null && turnsToNextSession > 0
                  ? ` in ${turnsToNextSession} turn${turnsToNextSession === 1 ? "" : "s"}`
                  : " soon"}
                , one every 8 turns).
              </p>
            ) : (
              sessionLine && <p className="mt-1 text-body-sm text-muted">{sessionLine}</p>
            )}
          </div>
        )}
      </CentralBankSection>

      {/* Senate confirmations: pending nominations the Senate votes on */}
      {activeNominations.length > 0 && (
        <CentralBankSection
          title="Senate confirmations"
          meta={
            state.viewerIsSenator
              ? "Pending Fed nominations. Cast your vote here or open the full Senate roll-call view."
              : "Pending Fed nominations awaiting a Senate confirmation vote."
          }
        >
          <ul className="divide-y divide-card-border/60">
            {activeNominations.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-2 py-3">
                <div className="min-w-0">
                  <Link
                    href={`/congress/nominations/${n.id}?kind=fomc`}
                    className="text-body font-medium text-foreground hover:text-primary hover:underline"
                  >
                    {n.nomineeName}
                  </Link>
                  <span className="ml-2 text-body-sm text-muted">
                    {n.seatLabel}
                    {n.occupantType === "npp" && " · NPP"}
                  </span>
                  <span className="mt-0.5 block text-body-sm tabular-nums text-muted">
                    {n.votesFor} for / {n.votesAgainst} against / {n.votesAbstain} abstain
                    {n.votingEndsOnTurn != null ? ` · closes turn ${n.votingEndsOnTurn}` : ""}
                  </span>
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <Link
                    href={`/congress/nominations/${n.id}?kind=fomc`}
                    className="text-body-sm text-primary hover:underline"
                  >
                    Senate vote
                  </Link>
                  {state.viewerIsSenator && (
                    <div className="flex items-center gap-1">
                      {n.viewerHasVoted ? (
                        <span className="text-body-sm text-muted">Vote cast</span>
                      ) : (
                        (["for", "against", "abstain"] as const).map((v) => (
                          <button
                            key={v}
                            disabled={voting}
                            onClick={() => confirmVote(n.id, v)}
                            className="rounded-md border border-card-border px-2.5 py-1 text-body-sm font-medium capitalize text-foreground transition-colors hover:bg-card-elevated disabled:opacity-40"
                          >
                            {v}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </CentralBankSection>
      )}

      {/* Recent sessions: how past votes went */}
      {(state.meetingHistory?.length ?? 0) > 0 && (
        <CentralBankSection title="Recent sessions" meta="How the last votes went, newest first.">
          <ul className="divide-y divide-card-border/60">
            {[...state.meetingHistory!].reverse().map((m, i) => (
              <li key={`${m.openedAtTurn}-${i}`} className="flex flex-wrap items-center gap-2 py-3">
                <span className="text-body font-medium text-foreground">
                  {MOTION_LABEL[m.motion]}
                  {m.motion !== "hold" &&
                    ` (${m.proposedDelta > 0 ? "+" : ""}${m.proposedDelta.toFixed(2)}pp)`}
                </span>
                <span
                  className={`text-body-sm font-medium ${
                    m.result === "passed" && m.executionOutcome !== "blocked"
                      ? "text-foreground"
                      : "text-muted"
                  }`}
                >
                  {m.executionOutcome === "blocked"
                    ? t("execution.blocked")
                    : m.result === "passed"
                      ? "Passed"
                      : m.result === "failed"
                        ? "Failed"
                        : "Resolved"}
                </span>
                {m.executionOutcome === "blocked" && (
                  <span className="w-full text-body-sm text-muted">
                    {t(
                      `execution.reason.${m.executionBlockedReason && ["fx-committed", "command-economy", "term-cap", "cooldown", "delta-hike", "delta-cut", "out-of-range", "invalid-rate"].includes(m.executionBlockedReason) ? m.executionBlockedReason : "unknown"}`
                    )}
                  </span>
                )}
                <span className="ml-auto text-body-sm tabular-nums text-muted">
                  {m.agree} for / {m.disagree} against / {m.abstain} abstain
                </span>
                <span className="w-full text-body-sm text-muted">
                  Turn {m.openedAtTurn}
                  {m.resolvedAtTurn != null && m.resolvedAtTurn !== m.openedAtTurn
                    ? `, resolved turn ${m.resolvedAtTurn}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        </CentralBankSection>
      )}

      <InlineError error={error} className="text-body-sm text-error" />

      {/* Nominate (executive only) */}
      {state.canNominate && (
        <CentralBankSection
          title="Nominate a governor"
          meta={
            isFedChairCountry(countryId)
              ? "Choose a vacant seat, a caretaker NPP seat, or a seat within 48 turns of term expiry. The Senate votes on all nominations; confirmed player Chairs must accept, and pre-expiry successors take office when the current term ends."
              : "Choose a vacant seat, a caretaker NPP seat, or a seat within 48 turns of term expiry. The nominee goes to the Senate for confirmation before taking the seat."
          }
        >
          <div className="max-w-2xl space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-body-sm text-muted">
                Seat{" "}
                <select
                  value={nomSeatId || board[0]?.seatId}
                  onChange={(e) => setNomSeatId(e.target.value)}
                  className="ml-1 rounded-md border border-card-border bg-background px-2 py-1 text-body text-foreground"
                >
                  {board.map((s) => {
                    const eligibility =
                      currentTurn != null
                        ? canNominateForFomcSeat(s, currentTurn)
                        : ({ allowed: true, mode: "vacant" } as const);
                    const statusSuffix =
                      s.occupantType === "vacant"
                        ? "vacant"
                        : s.occupantType === "npp"
                          ? "caretaker NPP"
                          : eligibility.allowed
                            ? s.termExpiresAtTurn != null
                              ? `renewal open, ends turn ${s.termExpiresAtTurn}`
                              : "renewal open"
                            : `opens turn ${eligibility.opensAtTurn}`;
                    return (
                      <option key={s.seatId} value={s.seatId}>
                        {s.isChair ? "Chair: " : ""}
                        {s.name} ({s.alignment}, {statusSuffix})
                      </option>
                    );
                  })}
                </select>
              </label>

              <div className="flex gap-1">
                {(["hawk", "dove"] as const).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setNomAlignment(a)}
                    className={`rounded-md border px-2.5 py-1 text-body-sm font-semibold ${
                      nomAlignment === a
                        ? "border-foreground/60 bg-card-elevated text-foreground"
                        : "border-card-border text-muted"
                    }`}
                  >
                    {a === "hawk" ? "Hawk" : "Dove"}
                  </button>
                ))}
              </div>
              {!isFedChairCountry(countryId) && (
                <label className="flex items-center gap-1.5 text-body-sm text-muted">
                  <input
                    type="checkbox"
                    checked={nomMakeChair}
                    onChange={(e) => setNomMakeChair(e.target.checked)}
                  />{" "}
                  Appoint as chair
                </label>
              )}
            </div>

            {(() => {
              const selectedSeat = board.find((s) => s.seatId === (nomSeatId || board[0]?.seatId));
              const pendingForSeat = selectedSeat
                ? pendingNominationBySeat.get(selectedSeat.seatId)
                : undefined;
              const eligibility =
                selectedSeat && currentTurn != null
                  ? canNominateForFomcSeat(selectedSeat, currentTurn)
                  : null;
              if (pendingForSeat?.status === "confirmed_pending_term") {
                return (
                  <p className="text-body-sm text-muted">
                    {pendingForSeat.nomineeName} is already confirmed to take this seat
                    {pendingForSeat.effectiveTurn != null
                      ? ` on turn ${pendingForSeat.effectiveTurn}`
                      : " when the current term ends"}
                    .
                  </p>
                );
              }
              if (pendingForSeat?.status === "awaiting_choice") {
                return (
                  <p className="text-body-sm text-muted">
                    {pendingForSeat.nomineeName} was confirmed by the Senate and is awaiting
                    acceptance.
                  </p>
                );
              }
              if (eligibility && !eligibility.allowed) {
                return (
                  <p className="text-body-sm text-muted">
                    Renewal nominations for this seat open on turn {eligibility.opensAtTurn}.
                  </p>
                );
              }
              return null;
            })()}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setNppNomState((prev) => ({ ...prev, mode: "character" }))}
                aria-pressed={nppNomState.mode === "character"}
                className={`rounded-md border px-3 py-1.5 text-body-sm font-medium ${
                  nppNomState.mode === "character"
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-card-border text-muted hover:bg-card-elevated"
                }`}
              >
                Player character
              </button>
              <button
                type="button"
                onClick={() => setNppNomState((prev) => ({ ...prev, mode: "npp" }))}
                aria-pressed={nppNomState.mode === "npp"}
                className={`rounded-md border px-3 py-1.5 text-body-sm font-medium ${
                  nppNomState.mode === "npp"
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-card-border text-muted hover:bg-card-elevated"
                }`}
              >
                AI candidate (NPP)
              </button>
            </div>

            {nppNomState.mode === "character" ? (
              <PlayerSelector
                onSelect={(c) => void nominate({ characterId: c.id })}
                countryId={countryId}
                placeholder="Search for a player to nominate…"
              />
            ) : (
              <div className="space-y-3">
                <NppNomineePicker
                  title="Pick an AI candidate"
                  candidates={nppNomState.npps.map((n) => ({
                    id: n._id,
                    name: n.name,
                    party: n.party || "Independent",
                    ideologyLabel: n.homeState || "NPP",
                    competence: 60,
                    confirmationOdds: 60,
                  }))}
                  selectedId={nppNomState.selectedId}
                  onSelect={(id) => setNppNomState((prev) => ({ ...prev, selectedId: id }))}
                  emptyMessage="No eligible AI candidates found."
                />
                <button
                  type="button"
                  disabled={!nppNomState.selectedId}
                  onClick={() => {
                    if (nppNomState.selectedId) {
                      void nominate({ nppId: nppNomState.selectedId });
                    }
                  }}
                  className="rounded-md bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted"
                >
                  Nominate selected candidate
                </button>
              </div>
            )}

            {nomStatus && <p className="text-body-sm text-foreground">{nomStatus}</p>}
          </div>
        </CentralBankSection>
      )}

      {/* Board roster */}
      <CentralBankSection title="Board of governors">
        <ul className="max-w-2xl divide-y divide-card-border/60">
          {board.map((seat) => {
            const pendingForSeat = pendingNominationBySeat.get(seat.seatId);
            const eligibility =
              currentTurn != null ? canNominateForFomcSeat(seat, currentTurn) : null;
            const roleTags = [
              seat.isChair ? "Chair" : null,
              seat.occupantType === "player"
                ? "Player"
                : seat.occupantType === "npp"
                  ? "Caretaker NPP"
                  : null,
            ].filter(Boolean);
            return (
              <li key={seat.seatId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body font-medium text-foreground">{seat.name}</span>
                    {roleTags.length > 0 && (
                      <span className="text-body-sm text-muted">{roleTags.join(" · ")}</span>
                    )}
                  </div>
                  {(seat.termExpiresAtTurn != null || pendingForSeat) && (
                    <p className="text-body-sm text-muted tabular-nums">
                      {seat.termExpiresAtTurn != null && (
                        <>
                          Term ends turn {seat.termExpiresAtTurn}
                          {seat.occupantType === "player" &&
                            eligibility?.allowed &&
                            " · Renewal open"}
                        </>
                      )}
                      {pendingForSeat?.status === "confirmed_pending_term" && (
                        <>
                          {seat.termExpiresAtTurn != null ? " · " : ""}
                          Incoming: {pendingForSeat.nomineeName}
                          {pendingForSeat.effectiveTurn != null
                            ? ` (turn ${pendingForSeat.effectiveTurn})`
                            : ""}
                        </>
                      )}
                      {pendingForSeat?.status === "awaiting_choice" && (
                        <>
                          {seat.termExpiresAtTurn != null ? " · " : ""}
                          Awaiting acceptance: {pendingForSeat.nomineeName}
                        </>
                      )}
                    </p>
                  )}
                </div>
                <span className="ml-auto flex items-center gap-2">
                  {seat.occupantType === "vacant" ? (
                    <span className="text-body-sm text-muted">Vacant</span>
                  ) : (
                    <AlignmentLabel alignment={seat.alignment} />
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </CentralBankSection>
    </div>
  );
}
