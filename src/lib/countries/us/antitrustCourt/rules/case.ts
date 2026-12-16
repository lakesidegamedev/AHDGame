export const ANTITRUST_COURT_VOTING_TURNS = 12;

export type FilingError =
  | "not_attorney_general"
  | "same_corporation"
  | "case_pending"
  | "target_unavailable"
  | "holding_unverified";

/** A filing must name a live, separately owned target with a verified holding. */
export function antitrustFilingError(input: {
  attorneyGeneral: boolean;
  respondentId: string;
  targetId: string;
  casePending: boolean;
  targetAvailable: boolean;
  holdingVerified: boolean;
}): FilingError | null {
  if (!input.attorneyGeneral) return "not_attorney_general";
  if (input.respondentId === input.targetId) return "same_corporation";
  if (input.casePending) return "case_pending";
  if (!input.targetAvailable) return "target_unavailable";
  if (!input.holdingVerified) return "holding_unverified";
  return null;
}

/** A ballot closes at the start of its decision turn. */
export function antitrustVotingOpen(openedTurn: number, currentTurn: number): boolean {
  return (
    Number.isSafeInteger(openedTurn) &&
    Number.isSafeInteger(currentTurn) &&
    openedTurn >= 0 &&
    currentTurn >= openedTurn &&
    currentTurn < openedTurn + ANTITRUST_COURT_VOTING_TURNS
  );
}
