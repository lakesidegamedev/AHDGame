/**
 * Historical default catch-up applies the missed output loss on future turns.
 * The schedule belongs to one world and one verified resolution per country.
 */
import type { CountryId } from "@/lib/constants/countries";
import { historicDefaultGdpCatchup, type SovereignDefaultHistory } from "./aftermath";

export interface HistoricalDefaultCatchupPlan {
  worldId: string;
  firstTurn: number;
  stopBeforeTurn?: number;
  resolutions: readonly {
    countryId: CountryId;
    defaultTurn: number;
    choice: "repudiate" | "restructure";
  }[];
}

export function historicalCatchupRetention(
  plan: HistoricalDefaultCatchupPlan | undefined,
  worldId: string,
  countryId: string,
  history: SovereignDefaultHistory,
  turn: number
): number {
  if (
    !plan ||
    worldId === "legacy" ||
    worldId !== plan.worldId ||
    !Number.isSafeInteger(plan.firstTurn) ||
    !Number.isSafeInteger(turn) ||
    turn < plan.firstTurn ||
    (plan.stopBeforeTurn !== undefined &&
      (!Number.isSafeInteger(plan.stopBeforeTurn) || turn >= plan.stopBeforeTurn)) ||
    !Array.isArray(plan.resolutions)
  )
    return 1;
  const resolution = plan.resolutions.find((entry) => entry?.countryId === countryId);
  if (
    !resolution ||
    resolution.defaultTurn !== history.lastDefaultTurn ||
    resolution.choice !== history.crisisChoice
  )
    return 1;
  const schedule = historicDefaultGdpCatchup(history, plan.firstTurn - 1);
  if (!schedule || turn >= plan.firstTurn + schedule.turns) return 1;
  return schedule.retentionPerTurn;
}
