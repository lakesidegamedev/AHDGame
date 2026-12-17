export const ORGANIZATION_OPENING_TURN = 49;

/** Every party opens at the same turn, after any founding elections are complete. */
export function organizationOpeningRefusal(
  currentTurn: number | undefined,
  foundingActive?: boolean
): string | undefined {
  if (foundingActive) return "Party organization opens after the founding elections and turn 48.";
  if (currentTurn != null && currentTurn < ORGANIZATION_OPENING_TURN) {
    return `Party organization opens on turn ${ORGANIZATION_OPENING_TURN}.`;
  }
  return undefined;
}
