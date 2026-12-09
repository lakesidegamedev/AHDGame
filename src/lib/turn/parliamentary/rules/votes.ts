/**
 * Parliamentary vote results. appointmentVoteHasMajority applies the
 * appointment or confidence-motion rule. noConfidenceMotionCarries uses
 * the majority threshold for the whole chamber.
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

/**
 * A no-confidence motion needs a majority of the whole chamber, so abstentions
 * and unvoted seats do not help it carry. Votes are weighted by seats held.
 * If neither a stored threshold nor chamber size is available, a strict
 * majority of votes cast is required.
 */
export function noConfidenceMotionCarries(input: {
  votesFor: number;
  votesAgainst: number;
  majorityThreshold?: number | null;
  totalSeats?: number | null;
}): boolean {
  const threshold = noConfidenceThreshold(input);
  if (threshold == null) return input.votesFor > input.votesAgainst;
  return input.votesFor >= threshold;
}
