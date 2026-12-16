export function publishedCommonsTimers(election: {
  electionType: string;
  startTurn?: number;
  primaryEndTurn?: number;
  endTurn?: number;
}): { startTurn: number; primaryEndTurn: number; endTurn: number } | null {
  const { electionType, startTurn, primaryEndTurn, endTurn } = election;
  if (
    electionType === "commons" &&
    startTurn != null &&
    primaryEndTurn != null &&
    endTurn != null &&
    startTurn < primaryEndTurn &&
    primaryEndTurn < endTurn
  ) {
    return { startTurn, primaryEndTurn, endTurn };
  }
  return null;
}
