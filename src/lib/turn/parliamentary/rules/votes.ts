import { CA_NO_CONFIDENCE_QUORUM } from "@/lib/countries/ca/institutionsFacts";

const NO_CONFIDENCE_QUORUM_BY_COUNTRY: Readonly<Record<string, number | undefined>> = {
  CA: CA_NO_CONFIDENCE_QUORUM,
};

/**
 * Parliamentary vote results. appointmentVoteHasMajority applies the
 * appointment or confidence-motion rule. No-confidence rules vary by country.
 */

/** Turn deadlines freeze on pause. Legacy ballots fall back to their closing date. */
export function isVoteClosed(
  vote: { closesOnTurn?: number | null; closesAt?: Date | null },
  currentTurn: number,
  effectiveNow: Date
): boolean {
  if (typeof vote.closesOnTurn === "number") return currentTurn >= vote.closesOnTurn;
  return !!vote.closesAt && effectiveNow.getTime() >= vote.closesAt.getTime();
}

/** An appointment requires more ayes than nays. An incumbent keeps office on a tie. */
export function appointmentVoteHasMajority(
  votesFor: number,
  votesAgainst: number,
  isConfidenceMotion?: boolean
): boolean {
  return isConfidenceMotion ? votesFor >= votesAgainst : votesFor > votesAgainst;
}

export function noConfidenceThreshold(input: {
  majorityThreshold?: number | null;
  totalSeats?: number | null;
}): number | null {
  const { majorityThreshold, totalSeats } = input;
  if (majorityThreshold != null && majorityThreshold > 0) return majorityThreshold;
  if (totalSeats != null && totalSeats > 0) return Math.floor(totalSeats / 2) + 1;
  return null;
}

export function noConfidenceQuorum(countryId: string | undefined): number | null {
  return NO_CONFIDENCE_QUORUM_BY_COUNTRY[countryId?.toUpperCase() ?? ""] ?? null;
}

export function noConfidenceMotionCarries(input: {
  countryId?: string;
  votesFor: number;
  votesAgainst: number;
  majorityThreshold?: number | null;
  totalSeats?: number | null;
}): boolean {
  const quorum = noConfidenceQuorum(input.countryId);
  if (quorum !== null) {
    return input.votesFor + input.votesAgainst >= quorum && input.votesFor > input.votesAgainst;
  }

  const threshold = noConfidenceThreshold(input);
  if (threshold == null) return input.votesFor > input.votesAgainst;
  return input.votesFor >= threshold;
}
