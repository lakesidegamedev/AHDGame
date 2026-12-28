export const ORGANIZATION_OPENING_TURN = 1;

/** End turn (inclusive) of the early-iteration national org-building fairness window. */
export const ORGANIZATION_EARLY_CAP_END_TURN = 0;

/** Maximum national-pool org builds per party per turn during the early-iteration window. */
export const ORGANIZATION_EARLY_WINDOW_NATIONAL_CLICK_CAP = 3;

/** Party organization building is open immediately from turn 1 with no 48-turn wait. */
export function organizationOpeningRefusal(
  _currentTurn: number | undefined,
  _foundingActive?: boolean
): string | undefined {
  return undefined;
}

/** True during the early-iteration ramp-in window immediately after opening (turns 49–72). */
export function isInOrganizationEarlyWindow(currentTurn: number | undefined): boolean {
  return (
    currentTurn != null &&
    currentTurn >= ORGANIZATION_OPENING_TURN &&
    currentTurn <= ORGANIZATION_EARLY_CAP_END_TURN
  );
}

/**
 * Early-iteration fairness guardrail for national-pool org building during
 * turns 49–72. Prevents newly chartered third parties with an auto-seated chair
 * from spamming uncontested national org boosts while default parties finish
 * founding chair elections or before leadership rosters settle.
 */
export function organizationEarlyNationalCapRefusal(input: {
  currentTurn: number | undefined;
  scope: "state" | "national-targeted";
  pendingDefaultChairElection?: boolean;
  nationalBuildsThisTurn?: number;
}): string | undefined {
  if (input.scope !== "national-targeted") return undefined;
  if (!isInOrganizationEarlyWindow(input.currentTurn)) return undefined;
  if (input.pendingDefaultChairElection) {
    return "National party organization building is paused while default parties complete founding national chair elections.";
  }
  if ((input.nationalBuildsThisTurn ?? 0) >= ORGANIZATION_EARLY_WINDOW_NATIONAL_CLICK_CAP) {
    return `Early-iteration fairness cap: national party organization building is limited to ${ORGANIZATION_EARLY_WINDOW_NATIONAL_CLICK_CAP} builds per turn through turn ${ORGANIZATION_EARLY_CAP_END_TURN}. Try again next turn.`;
  }
  return undefined;
}
