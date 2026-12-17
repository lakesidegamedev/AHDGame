export type CourtVote = "order" | "dismiss";

export interface SeatedCourtVoter {
  seatNumber: number;
  characterId?: string;
  tenureId?: string;
  economicLean?: number | null;
  automated: boolean;
}

export interface CourtBallot {
  seatNumber: number;
  characterId: string;
  tenureId: string;
  vote: CourtVote;
}

/** Count only votes of the justices occupying their seats at decision time. */
export function tallyAntitrustCourtVote(
  seats: readonly SeatedCourtVoter[],
  ballots: readonly CourtBallot[]
): { order: number; dismiss: number; outcome: CourtVote } {
  let order = 0;
  let dismiss = 0;
  for (const seat of seats) {
    let vote: CourtVote | undefined;
    if (seat.automated) {
      if ((seat.economicLean ?? 0) < 0) vote = "order";
      else if ((seat.economicLean ?? 0) > 0) vote = "dismiss";
    } else if (seat.characterId && seat.tenureId) {
      for (const ballot of ballots) {
        if (
          ballot.seatNumber === seat.seatNumber &&
          ballot.characterId === seat.characterId &&
          ballot.tenureId === seat.tenureId
        )
          vote = ballot.vote;
      }
    }
    if (vote === "order") order++;
    else if (vote === "dismiss") dismiss++;
  }
  return { order, dismiss, outcome: order > dismiss ? "order" : "dismiss" };
}
