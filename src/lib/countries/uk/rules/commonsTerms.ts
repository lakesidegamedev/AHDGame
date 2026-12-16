import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getCycleAnchors, type CycleAnchorContext } from "@/lib/elections/cycleAnchorContext";

/** Scheduled close on the five-year calendar for terms without a stored anchor. */
export function legacyCommonsEndTurn(cycle: number, ctx: CycleAnchorContext): number {
  return getCycleAnchors(ctx).ukCommons + (cycle - 1) * 5 * TURNS_PER_YEAR;
}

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
