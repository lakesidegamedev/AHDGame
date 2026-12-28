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

export interface RunoffRoundLike {
  specialPresidentRound?: 1 | 2;
  brazilPresidentialRound?: 1 | 2;
  russianPresidentialRound?: { round?: number } | null;
}

/**
 * True for a presidential runoff. Its ballot is fixed by the first round, so
 * nobody may file even though it has no primary window.
 */
export function isPresidentialRunoff(election: RunoffRoundLike): boolean {
  return (
    election.specialPresidentRound === 2 ||
    election.brazilPresidentialRound === 2 ||
    election.russianPresidentialRound?.round === 2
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
