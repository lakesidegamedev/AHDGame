import type { Db } from "mongodb";
import type { GameIteration } from "@/lib/db/types/gameState";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { PrimaryResultEntry } from "@/lib/db/types/voteTally";
import { ANALYTICS_ELECTION_TYPES } from "./electionTypes";
import { captureServerGameEvent } from "./serverPosthog";

function safeElectionType(value: string): string {
  return ANALYTICS_ELECTION_TYPES.has(value) ? value : "unknown";
}

function percentage(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
}

/** Aggregate, system-identified election outcomes contain no player identity. */
export async function captureElectionResolved(input: {
  db: Db;
  electionId: string;
  electionType: string;
  phase?: "primary" | "general";
  scope: "national" | "regional";
  candidateCount: number;
  playerCandidateCount: number;
  /** `unknown` is used where the persisted tally has no eligible-voter denominator. */
  turnoutPct: number | "unknown";
  seatsAvailable: number;
  nationId?: string;
  turn: number;
  iteration?: GameIteration | null;
}): Promise<void> {
  await captureServerGameEvent({
    db: input.db,
    event: "election_resolved",
    distinctId: "system:election-outcomes",
    insertId: `election-resolved:${input.electionId}:${input.phase ?? "general"}`,
    turn: input.turn,
    iteration: input.iteration,
    ...(input.nationId ? { nationId: input.nationId } : {}),
    properties: {
      election_id: input.electionId,
      election_type: safeElectionType(input.electionType),
      phase: input.phase ?? "general",
      scope: input.scope,
      candidate_count: Math.max(0, Math.trunc(input.candidateCount)),
      player_candidate_count: Math.max(0, Math.trunc(input.playerCandidateCount)),
      turnout_pct: input.turnoutPct === "unknown" ? "unknown" : percentage(input.turnoutPct),
      seats_available: Math.max(0, Math.trunc(input.seatsAvailable)),
    },
  });
}

/** Format a committed primary result without expanding the election resolver. */
export async function capturePrimaryOutcome(
  db: Db,
  election: Pick<Election, "_id" | "electionType" | "state" | "countryId">,
  candidates: readonly Pick<ElectionCandidate, "isNPP">[],
  resultsByParty: Record<string, readonly Pick<PrimaryResultEntry, "won">[]>,
  turn: number
): Promise<void> {
  await captureElectionResolved({
    db,
    electionId: election._id.toString(),
    electionType: election.electionType,
    phase: "primary",
    scope:
      election.electionType === "president" || election.state === election.countryId
        ? "national"
        : "regional",
    candidateCount: candidates.length,
    playerCandidateCount: candidates.filter((candidate) => !candidate.isNPP).length,
    turnoutPct: "unknown",
    seatsAvailable: Object.values(resultsByParty)
      .flat()
      .filter((candidate) => candidate.won).length,
    nationId: election.countryId ?? "US",
    turn,
  });
}

/** One server outcome per player winner, identified by the existing opaque account ID. */
export async function captureElectionWon(input: {
  db: Db;
  accountId?: string;
  electionId: string;
  electionType: string;
  partyId: string;
  seatCount: number;
  voteSharePct: number | "unknown";
  marginPct: number | "unknown";
  incumbent: boolean | "unknown";
  winnerOrdinal?: number;
  nationId?: string;
  turn: number;
  iteration?: GameIteration | null;
}): Promise<void> {
  await captureServerGameEvent({
    db: input.db,
    event: "election_won",
    distinctId: input.accountId ?? "system:election-outcomes",
    insertId: `election-won:${input.electionId}:${Math.max(0, Math.trunc(input.winnerOrdinal ?? 0))}`,
    turn: input.turn,
    iteration: input.iteration,
    ...(input.nationId ? { nationId: input.nationId } : {}),
    properties: {
      election_id: input.electionId,
      election_type: safeElectionType(input.electionType),
      party_id: /^[A-Za-z0-9_-]{1,32}$/.test(input.partyId) ? input.partyId : "unknown",
      office: safeElectionType(input.electionType),
      seat_count: Math.max(0, Math.trunc(input.seatCount)),
      vote_share_pct: input.voteSharePct === "unknown" ? "unknown" : percentage(input.voteSharePct),
      margin_pct: input.marginPct === "unknown" ? "unknown" : percentage(input.marginPct),
      margin: input.marginPct === "unknown" ? "unknown" : percentage(input.marginPct),
      incumbent: input.incumbent,
      outcome_source: "server_resolution",
    },
  });
}
