"use client";

import { useState } from "react";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { getMessageStyle } from "@/lib/utils/formattersCore";
import { partyApiUrl } from "@/lib/urls";
import type {
  NationalElectionEntry,
  NationalPosition,
} from "../../../../../../lib/parties/dto/partyView";
import { getPositionLabels, POSITION_DESC } from "./helpers";
import { apiErrorText } from "@/lib/errors/catalog";
import type { PartyLeadershipTitles } from "@/lib/db/types/party";
import { ElectionClockBadge } from "./ElectionClockBadge";

// Renders "Available in 5h 23m" / "Available in 47m" from a positive
// remaining-ms value. Used in the Run button's disabled state when the
// viewer is inside the new-character cooldown.
function formatCooldownLabel(ms: number): string {
  const totalMinutes = Math.ceil(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `Available in ${minutes}m`;
  return `Available in ${hours}h ${minutes}m`;
}

export function NationalElectionPanel({
  election,
  position,
  partyId,
  country,
  leadershipTitles,
  canVote,
  canRun,
  runCooldownUntil,
  userVote,
  isCandidate: isCandidateHere,
  isCandidateElsewhere,
  currentTurn,
  electionMethod,
  onRefresh,
}: {
  election: NationalElectionEntry | null;
  position: NationalPosition;
  /** No longer drawn: party color appears only as a swatch beside the name. */
  partyColor?: string;
  partyId: string;
  country: string;
  leadershipTitles?: PartyLeadershipTitles | null;
  canVote: boolean;
  canRun: boolean;
  runCooldownUntil: string | null;
  userVote: { candidateId: string; candidateName: string } | null;
  isCandidate: boolean;
  isCandidateElsewhere: boolean;
  currentTurn: number;
  /** How national leadership elections are tallied; absent/undefined means "party" (one-person one-vote). */
  electionMethod?: "party" | "committee" | "influence";
  onRefresh: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");

  const act = async (endpoint: string, body: object) => {
    setLoading(true);
    setMsg("");
    try {
      const res = await fetch(`${partyApiUrl(country, partyId)}/election/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      setMsg(res.ok ? `✓ ${data.message}` : `✗ ${apiErrorText(data, "Request failed")}`);
      if (res.ok) onRefresh();
    } catch {
      setMsg("✗ Network error");
    } finally {
      setLoading(false);
    }
  };

  const label = getPositionLabels(country, leadershipTitles)[position];

  const useInfluence = electionMethod === "influence";

  if (!election)
    return (
      <div className="rounded-xl border border-card-border bg-card p-5">
        <p className="text-body font-semibold mb-1">{label}</p>
        <p className="text-body-sm text-muted">No election data yet.</p>
      </div>
    );

  const isVoting = election.status === "voting";
  const remaining = Math.max(0, election.endTurn - currentTurn);
  const cooldownMs = runCooldownUntil ? new Date(runCooldownUntil).getTime() - Date.now() : 0;
  const cooldownActive = cooldownMs > 0;
  const cooldownLabel = cooldownActive ? formatCooldownLabel(cooldownMs) : "";

  return (
    <div className="group rounded-xl border border-card-border bg-card overflow-hidden shadow-sm transition-all hover:shadow-md hover:border-card-border/80">
      <div className="relative border-b border-card-border/50 bg-card-muted/30 px-5 py-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <h3 className="font-bold text-body-lg text-foreground">{label} election</h3>
              {isVoting && (
                <span className="h-2 w-2 rounded-full bg-red-500" title="Voting in progress" />
              )}
            </div>
            <p className="text-body-sm text-muted max-w-[85%] leading-relaxed">
              {POSITION_DESC[position]}
            </p>
          </div>

          <div className="shrink-0 text-right">
            <ElectionClockBadge
              isVoting={isVoting}
              remaining={remaining}
              status={election.status}
              urgentAt={12}
              warnAt={24}
            />
          </div>
        </div>
      </div>

      <div className="p-5 space-y-5">
        {election.status === "completed" && (
          <div
            className={`rounded-lg border p-3 flex items-center gap-3 ${election.winnerName ? "bg-green-500/5 border-green-500/20" : "bg-muted/5 border-muted/20"}`}
          >
            {election.winnerName ? (
              <>
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-green-500/10 text-green-500">
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <div>
                  <p className="text-body font-semibold text-foreground">
                    <span className="text-green-500">{election.winnerName}</span> elected
                  </p>
                  <p className="text-body-sm text-muted">New {label} confirmed</p>
                </div>
              </>
            ) : (
              <p className="text-body text-muted italic pl-1">
                No candidates — position unchanged.
              </p>
            )}
          </div>
        )}

        {msg && (
          <div className={`rounded-lg p-3 text-body font-medium ${getMessageStyle(msg)}`}>
            {msg}
          </div>
        )}

        {isVoting && canRun && (
          <div className="flex gap-2">
            {!isCandidateHere && (
              <button
                onClick={() => act("enter", { position })}
                disabled={loading || isCandidateElsewhere || cooldownActive}
                title={
                  cooldownActive
                    ? cooldownLabel
                    : isCandidateElsewhere
                      ? "Withdraw from your other candidacy first"
                      : undefined
                }
                className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-body-sm font-bold text-primary-foreground transition-colors hover:bg-primary-dark disabled:cursor-not-allowed disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
              >
                {loading ? "Processing..." : cooldownActive ? cooldownLabel : `Run for ${label}`}
              </button>
            )}
            {isCandidateHere && (
              <button
                onClick={() => {
                  if (confirm("Withdraw from this race?"))
                    act("enter", { position, withdraw: true });
                }}
                disabled={loading}
                className="inline-flex items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-body-sm font-bold text-red-400 transition-colors hover:bg-red-500/20 disabled:opacity-50"
              >
                {loading ? "Processing..." : "Withdraw campaign"}
              </button>
            )}
          </div>
        )}

        {/* Under the committee method a member may stand but not vote. Say so,
            rather than silently rendering no Vote buttons (ticket #1291). */}
        {isVoting && canRun && !canVote && electionMethod === "committee" && (
          <div className="rounded-lg border border-card-border bg-card-elevated p-3 text-body-sm text-muted">
            This party elects its leadership by committee vote. You can stand for a seat, but only
            committee members and national leadership cast ballots in this race.
          </div>
        )}

        <div>
          <h4 className="mb-3 text-body-sm font-semibold text-muted flex items-center gap-2">
            Candidates
            <span className="rounded-full bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted-foreground">
              {election.candidates.length}
            </span>
            {useInfluence && (
              <span
                className="text-body-sm font-normal text-muted"
                title="Influence weighted voting"
              >
                Influence committed
              </span>
            )}
          </h4>

          {election.candidates.length === 0 ? (
            <div className="rounded-lg border border-dashed border-card-border p-6 text-center">
              <p className="text-body text-muted">No candidates have entered this race yet.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {election.candidates.map((c) => {
                const isMyVote = userVote?.candidateId === c.characterId;
                const displayVoteCount = useInfluence
                  ? Number(c.voteCount.toFixed(2))
                  : c.voteCount;
                const pct =
                  election.totalVotes > 0
                    ? useInfluence
                      ? Number(((c.voteCount / election.totalVotes) * 100).toFixed(2))
                      : Math.round((c.voteCount / election.totalVotes) * 100)
                    : 0;

                return (
                  <div
                    key={c.id}
                    className={`relative overflow-hidden rounded-xl border bg-card-elevated/30 p-3 transition-all ${
                      isMyVote
                        ? "border-2 border-foreground/50"
                        : "border-card-border hover:border-card-border/80"
                    }`}
                  >
                    {/* Progress bar background */}
                    <div
                      className="absolute bottom-0 left-0 top-0 bg-foreground/5 transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />

                    <div className="relative flex items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <Link
                          href={`/character/${c.sequentialId ?? c.characterId}`}
                          aria-hidden="true"
                          tabIndex={-1}
                          className="shrink-0 rounded-lg"
                        >
                          <Avatar
                            url={c.avatarUrl}
                            name={c.characterName}
                            size="h-10 w-10"
                            borderKey={c.borderKey}
                            tintColor={c.tintColor}
                          />
                        </Link>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/character/${c.sequentialId ?? c.characterId}`}
                              className="font-bold text-foreground hover:text-primary hover:underline truncate"
                            >
                              {c.characterName}
                            </Link>
                            {c.isCurrentHolder && (
                              <span className="inline-flex shrink-0 items-center text-body-sm text-muted">
                                Incumbent
                              </span>
                            )}
                          </div>

                          {isMyVote && (
                            <div className="mt-1 flex items-center gap-1.5 text-body-sm font-medium text-green-400">
                              <svg
                                className="h-3 w-3"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2}
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M5 13l4 4L19 7"
                                />
                              </svg>
                              Your vote
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-4 shrink-0">
                        <div className="text-right">
                          <div className="text-heading font-bold tabular-nums leading-none">
                            {displayVoteCount}
                          </div>
                          <div className="text-body-sm font-medium text-muted mt-0.5">
                            {election.totalVotes > 0 ? `${pct}%` : "—"}
                          </div>
                        </div>

                        {isVoting && canVote && !isMyVote && (
                          <button
                            onClick={() => act("vote", { position, candidateId: c.characterId })}
                            disabled={loading}
                            className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-semibold shadow-sm transition-all hover:border-primary hover:text-primary disabled:opacity-50"
                          >
                            Vote
                          </button>
                        )}
                        {isVoting && canVote && isMyVote && (
                          <button
                            disabled
                            className="cursor-default rounded-lg border border-transparent bg-green-500/10 px-3 py-1.5 text-body-sm font-semibold text-green-500 opacity-50"
                          >
                            Voted
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
