/** Sovereign lockouts block new bond sales until the recorded reopening turn. */
export function isSovereignMarketLocked(
  lockedUntilTurn: number | null | undefined,
  turn: number
): boolean {
  return lockedUntilTurn != null && turn < lockedUntilTurn;
}
