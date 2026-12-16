import { serverEnv } from "@/lib/config/read";
import { resolveAnomalyScanCadence } from "./anomalyScanCadence";

const SNAPSHOT_EVERY_TURNS = 4;

const SNAPSHOT_OFFSETS = new Map([
  ["investorRankingSnapshot", 0],
  ["partyHistorySnapshot", 1],
  ["researchTelemetry", 2],
  ["careerPostSync", 3],
]);

/** AHD_SNAPSHOT_EVERY_TURNS=1 enables per-turn history and rankings. */
export function resolveSnapshotCadence(env = serverEnv()): number {
  const parsed = Number(env.AHD_SNAPSHOT_EVERY_TURNS);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : SNAPSHOT_EVERY_TURNS;
}

export function getSnapshotCadencePredicate(
  turn: number,
  everyTurns = resolveSnapshotCadence(),
  portfolioEveryTurns = resolveAnomalyScanCadence()
): (phase: string) => boolean {
  return (phase) => {
    if (turn <= 2) return true;
    if (phase === "portfolioSnapshot" || phase === "corpPortfolioSnapshot") {
      return turn % portfolioEveryTurns === 0;
    }
    const offset = SNAPSHOT_OFFSETS.get(phase);
    return offset === undefined || turn % everyTurns === offset % everyTurns;
  };
}
