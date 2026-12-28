/**
 * Helpers for general-only elections (no primary phase, unlimited candidates
 * per party advancing straight into the general vote window).
 */

export interface GeneralOnlyElectionLike {
  startTurn?: number | null;
  primaryEndTurn?: number | null;
  primaryDurationHours?: number | null;
}

/**
 * True when an election has no primary window: either `primaryDurationHours`
 * is explicitly 0 or `primaryEndTurn <= startTurn`.
 */
export function isGeneralOnlyElection(election: GeneralOnlyElectionLike): boolean {
  return (
    election.primaryDurationHours === 0 ||
    (typeof election.startTurn === "number" &&
      typeof election.primaryEndTurn === "number" &&
      election.primaryEndTurn <= election.startTurn)
  );
}

/**
 * True when party primary elimination is disabled so every registered
 * candidate advances to the general ballot.
 */
export function isUnlimitedPartyCandidatesElection(
  election: GeneralOnlyElectionLike,
  regionMode?: string | null
): boolean {
  return isGeneralOnlyElection(election) || regionMode === "rp";
}
