/**
 * Round links for two-round presidential elections, whichever country rule
 * opened the runoff (special president, Brazil, Russian native ballot or the
 * direct two-round presidencies). Both rounds share a seatId and a cycle, so
 * the seat URL alone cannot tell them apart.
 */
import type { ObjectId } from "mongodb";

export interface PresidentialRoundFields {
  specialPresidentRound?: 1 | 2;
  specialPresidentPredecessorId?: ObjectId;
  brazilPresidentialRound?: 1 | 2;
  brazilPresidentialPredecessorId?: ObjectId;
  russianPresidentialRound?: { round?: 1 | 2; predecessorElectionId?: ObjectId } | null;
}

/** First-round election id of a runoff, from whichever field the rule wrote. */
export function presidentialRunoffPredecessorId(e: PresidentialRoundFields): string | undefined {
  const id =
    e.specialPresidentPredecessorId ??
    e.brazilPresidentialPredecessorId ??
    e.russianPresidentialRound?.predecessorElectionId;
  return id ? id.toString() : undefined;
}

/** Sort that puts the deciding round first: round 2 before round 1. */
export const DECISIVE_PRESIDENTIAL_ROUND_SORT = {
  specialPresidentRound: -1,
  brazilPresidentialRound: -1,
  "russianPresidentialRound.round": -1,
} as const;

/** Sort that lists a first round before its runoff inside one cycle. */
export const PRESIDENTIAL_ROUND_ASC_SORT = {
  specialPresidentRound: 1,
  brazilPresidentialRound: 1,
  "russianPresidentialRound.round": 1,
} as const;

/** Matches the runoff opened from a given first-round election, if any. */
export function runoffSuccessorFilter(firstRoundId: ObjectId): Record<string, unknown> {
  return {
    status: { $ne: "cancelled" },
    $or: [
      { specialPresidentPredecessorId: firstRoundId },
      { brazilPresidentialPredecessorId: firstRoundId },
      { "russianPresidentialRound.predecessorElectionId": firstRoundId },
    ],
  };
}
