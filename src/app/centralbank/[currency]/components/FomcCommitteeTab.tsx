"use client";

import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";

import { InlineError } from "@/components/ui/InlineError";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { PlayerSelector } from "@/components/PlayerSelector";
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
    async (characterId: string) => {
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
            nomineeCharacterId: characterId,
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(apiErrorText(body, "Nomination failed"));
        }
        setNomStatus("Nomination sent to the Senate for confirmation.");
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

  const { board, meeting } = state;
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
        }
      >
        {meeting ? (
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
      {(state.nominations?.length ?? 0) > 0 && (
        <CentralBankSection
          title="Senate confirmations"
          meta={
            state.viewerIsSenator
              ? "Pending Fed nominations. As a Senator, cast your vote to confirm or reject."
              : "Pending Fed nominations awaiting a Senate confirmation vote."
          }
        >
          <ul className="divide-y divide-card-border/60">
            {state.nominations!.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-2 py-3">
                <div className="min-w-0">
                  <span className="text-body font-medium text-foreground">{n.nomineeName}</span>
                  <span className="ml-2 text-body-sm text-muted">
                    {n.seatLabel}
                    {n.occupantType === "npp" && " · NPP"}
                  </span>
                  <span className="mt-0.5 block text-body-sm tabular-nums text-muted">
                    {n.votesFor} for / {n.votesAgainst} against / {n.votesAbstain} abstain
                    {n.votingEndsOnTurn != null ? ` · closes turn ${n.votingEndsOnTurn}` : ""}
                  </span>
                </div>
                {state.viewerIsSenator && (
                  <div className="ml-auto flex items-center gap-1">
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
              ? "Choose a seat and temperament, then pick a player. The chair seat must be vacant; the Senate votes and the nominee must accept before taking office."
              : "Choose a seat and temperament, then pick a player. The nominee goes to the Senate for confirmation before taking the seat."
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
                  {board.map((s) => (
                    <option key={s.seatId} value={s.seatId}>
                      {s.isChair ? "Chair: " : ""}
                      {s.name} ({s.alignment})
                    </option>
                  ))}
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

            <PlayerSelector
              onSelect={(c) => void nominate(c.id)}
              countryId={countryId}
              placeholder="Search for a player to nominate…"
            />

            {nomStatus && <p className="text-body-sm text-foreground">{nomStatus}</p>}
          </div>
        </CentralBankSection>
      )}

      {/* Board roster */}
      <CentralBankSection title="Board of governors">
        <ul className="max-w-2xl divide-y divide-card-border/60">
          {board.map((seat) => (
            <li key={seat.seatId} className="flex items-center gap-3 py-2.5">
              <span className="text-body font-medium text-foreground">{seat.name}</span>
              {(seat.isChair || seat.occupantType === "player") && (
                <span className="text-body-sm text-muted">
                  {[seat.isChair ? "Chair" : null, seat.occupantType === "player" ? "Player" : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              <span className="ml-auto flex items-center gap-2">
                {seat.occupantType === "vacant" ? (
                  <span className="text-body-sm text-muted">Vacant</span>
                ) : (
                  <AlignmentLabel alignment={seat.alignment} />
                )}
              </span>
            </li>
          ))}
        </ul>
      </CentralBankSection>
    </div>
  );
}
