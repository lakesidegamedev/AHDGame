/**
 * When the next board seat changes hands.
 *
 * A director's seat opens when the term the turn loop wrote ends. Vacant seats
 * are not a scheduled election, so they do not count here. Plain data in,
 * plain data out.
 */

export interface BoardTerm {
  directorName?: string | null;
  termEndTurn?: number;
}

/** Turn the board loses its next director to term expiry, or null without one. */
export function nextBoardElectionTurn(
  seats: ReadonlyArray<BoardTerm> | null | undefined
): number | null {
  const ends = (seats ?? [])
    .filter((seat) => seat.directorName)
    .map((seat) => seat.termEndTurn)
    .filter((turn): turn is number => typeof turn === "number");

  return ends.length > 0 ? Math.min(...ends) : null;
}
