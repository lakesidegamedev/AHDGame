"use client";

import { DenseSection } from "../dense/DenseKit";
import { formatCount } from "@/lib/ui/numbers";
import { boardHelp } from "@/lib/corporations/board/helpText";

export interface BoardElectionSeat {
  seat: number;
  directorName: string | null;
  termEndTurn: number;
}

export interface BoardBallot {
  seat: number;
  totalVotes?: number;
  candidates: Array<{ characterId: string; name: string; shares: number; votes?: number }>;
}

export interface BoardElectionHolder {
  kind: string;
  id: string;
  name: string;
  shares: number;
  superShares: number;
  votingPower: number;
  ceoName?: string | null;
}

interface BoardElectionsSectionProps {
  seats: BoardElectionSeat[];
  upForElection: number[];
  openSeats: number[];
  nextElectionTurn: number | null;
  currentTurn: number;
  ballots: BoardBallot[];
  holders: BoardElectionHolder[];
  canVote: boolean;
  myCharacterId?: string | null;
  nppVoteStats?: Record<string, number>;
  runningFor: number | null;
  votingFor: string | null;
  onRun: (seat: number) => void;
  onVote: (seat: number, candidateId: string) => void;
}

const HOLDER_KIND_LABELS: Record<string, string> = {
  character: "Character",
  corporation: "Company",
  imperial: "Imperial",
  npp: "NPP",
};

/** Board elections: which seats are open, when the next term ends, and who votes. */
export default function BoardElectionsSection({
  seats,
  upForElection,
  openSeats,
  nextElectionTurn,
  currentTurn,
  ballots,
  holders,
  canVote,
  myCharacterId,
  nppVoteStats,
  runningFor,
  votingFor,
  onRun,
  onVote,
}: BoardElectionsSectionProps) {
  const openSeatNames = openSeats.map((seat) => `Seat ${seat + 1}`).join(", ");
  const nextExpirySeats =
    nextElectionTurn === null
      ? []
      : seats.filter((seat) => seat.directorName && seat.termEndTurn === nextElectionTurn);
  const turnsUntilExpiry = nextElectionTurn === null ? null : nextElectionTurn - currentTurn;
  const declaredCount = ballots.reduce((total, ballot) => total + ballot.candidates.length, 0);
  const myRunningSeat =
    myCharacterId == null
      ? null
      : (ballots.find((ballot) =>
          ballot.candidates.some((candidate) => candidate.characterId === myCharacterId)
        )?.seat ?? null);

  return (
    <DenseSection
      title="Board Elections"
      help={boardHelp("elections")}
      meta={`${upForElection.length} open · ${declaredCount} candidates`}
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-card-border bg-card p-3 space-y-1">
          {openSeats.length > 0 ? (
            <p className="text-body text-foreground">
              {openSeatNames} {openSeats.length === 1 ? "is" : "are"} open now. A vote resolves at
              the end of this turn.
            </p>
          ) : (
            <p className="text-body text-muted">No seat is open right now.</p>
          )}
          {nextElectionTurn !== null && turnsUntilExpiry !== null && (
            <p className="text-body-sm text-muted">
              Next term ends on turn T{nextElectionTurn}
              {turnsUntilExpiry > 0
                ? `, in ${formatCount(turnsUntilExpiry)} ${turnsUntilExpiry === 1 ? "turn" : "turns"}`
                : ", now"}
              {nextExpirySeats.length > 0
                ? ` (${nextExpirySeats.map((seat) => `Seat ${seat.seat + 1}`).join(", ")})`
                : ""}
              .
            </p>
          )}
          {upForElection.length === 0 && (
            <p className="text-body-sm text-muted">
              No election is scheduled. A seat opens when a director&apos;s term ends or a director
              resigns.
            </p>
          )}
        </div>

        <p className="text-body text-muted">
          Shareholders with at least one share may run for an open seat. Voting power is weighted by
          shares held, with super shares counting extra. A company&apos;s shares are voted by its
          CEO, so a CEO casts both their own stake and their company&apos;s stake.
        </p>

        {canVote && upForElection.length > 0 && (
          <div className="space-y-2">
            <h4 className="text-body-sm font-semibold text-muted uppercase tracking-wide">
              Run for a seat
            </h4>
            {myRunningSeat !== null && (
              <p className="text-body-sm text-muted">
                You are already running for Seat {myRunningSeat + 1}. Running for another seat
                replaces it.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {upForElection.map((seatIdx) => (
                <button
                  key={seatIdx}
                  type="button"
                  onClick={() => onRun(seatIdx)}
                  disabled={runningFor === seatIdx}
                  className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors disabled:opacity-50"
                >
                  {runningFor === seatIdx ? "Running..." : `Run for Seat ${seatIdx + 1}`}
                </button>
              ))}
            </div>
          </div>
        )}

        {canVote &&
          ballots.map((ballot) => (
            <div key={ballot.seat} className="space-y-1">
              <h4 className="text-body-sm font-semibold text-muted uppercase tracking-wide">
                Seat {ballot.seat + 1} ballot
                {ballot.totalVotes ? ` · ${formatCount(ballot.totalVotes)} votes cast` : ""}
              </h4>
              {ballot.candidates.length === 0 ? (
                <p className="text-body-sm text-muted italic">
                  No candidates yet. A shareholder must run for this seat first.
                </p>
              ) : (
                <div className="divide-y divide-card-border/60">
                  {ballot.candidates.map((candidate) => {
                    const voteKey = `${ballot.seat}-${candidate.characterId}`;
                    return (
                      <div key={voteKey} className="flex items-center justify-between py-2">
                        <div className="min-w-0">
                          <div className="text-body font-medium truncate">{candidate.name}</div>
                          <div className="text-body-sm text-muted">
                            {formatCount(candidate.shares)} shares ·{" "}
                            {formatCount(candidate.votes ?? 0)} votes
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onVote(ballot.seat, candidate.characterId)}
                          disabled={votingFor === voteKey}
                          className="rounded border border-card-border px-2 py-1 text-body-sm hover:bg-muted transition-colors disabled:opacity-50"
                        >
                          {votingFor === voteKey ? "Voting..." : "Vote"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}

        {nppVoteStats && Object.keys(nppVoteStats).length > 0 && (
          <div className="space-y-1">
            <h4 className="text-body-sm font-semibold text-muted uppercase tracking-wide">
              NPP voting (last election)
            </h4>
            <div className="divide-y divide-card-border/60">
              {Object.entries(nppVoteStats).map(([candidateId, power]) => {
                const name =
                  ballots.flatMap((b) => b.candidates).find((c) => c.characterId === candidateId)
                    ?.name ?? candidateId.slice(-6);
                return (
                  <div
                    key={candidateId}
                    className="flex items-center justify-between py-1 text-body-sm"
                  >
                    <span className="text-muted">{name}</span>
                    <span className="text-muted">{formatCount(power)} NPP votes</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {holders.length > 0 && (
          <div className="space-y-1">
            <h4 className="text-body-sm font-semibold text-muted uppercase tracking-wide">
              Voting shareholders
            </h4>
            <div className="divide-y divide-card-border/60">
              {holders.map((holder) => (
                <div key={`${holder.kind}-${holder.id}`} className="py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 text-body font-medium truncate">
                      {holder.name}
                      <span className="ml-2 text-body-sm font-normal text-muted">
                        {HOLDER_KIND_LABELS[holder.kind] ?? holder.kind}
                      </span>
                    </div>
                    <div className="shrink-0 text-body-sm text-muted">
                      {formatCount(holder.votingPower)} votes
                    </div>
                  </div>
                  <div className="text-body-sm text-muted">
                    {formatCount(holder.shares)} shares
                    {holder.superShares > 0 && `, ${holder.superShares} super`}
                    {holder.kind === "corporation" &&
                      ` · voted by CEO ${holder.ceoName ?? "unknown"}`}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </DenseSection>
  );
}
