import { isUnownedFailedTurn } from "@/simulation/engine/turnResumeBootstrap";
import type { Corporation } from "@/lib/db/types/corporation";
import type { GameState } from "@/lib/db/types/gameState";

type Policy = Pick<Corporation, "blockedTradeCorporationIds" | "inFlightTradePolicy">;
type Clock = Pick<
  GameState,
  | "isProcessing"
  | "processingKind"
  | "processingTargetTurn"
  | "currentTurn"
  | "worldEpochId"
  | "processingPhase"
  | "processingPhaseStatuses"
  | "processingPhaseResults"
>;

/** The policy in force at the beginning of a specific automated agreement turn. */
export function automatedTradePolicy(
  corp: Policy,
  turn: number,
  worldEpoch: string | null | undefined
): readonly string[] {
  const snapshot = corp.inFlightTradePolicy;
  return snapshot?.turn === turn && snapshot.worldEpoch === (worldEpoch ?? null)
    ? snapshot.blockedIds
    : (corp.blockedTradeCorporationIds ?? []);
}

/** Preserve the pre-edit policy for a turn already locked, including bootstrap and recovery. */
export function policyBeforeEdit(
  corp: Policy,
  clock: Clock
): Corporation["inFlightTradePolicy"] | undefined {
  const lockedTurn = clock.isProcessing === true && clock.processingKind === "turn";
  if (!lockedTurn && !isUnownedFailedTurn(clock)) return undefined;
  const turn = clock.processingTargetTurn ?? clock.currentTurn + 1;
  if (turn <= clock.currentTurn) return undefined;
  const worldEpoch = clock.worldEpochId ?? null;
  if (corp.inFlightTradePolicy?.turn === turn && corp.inFlightTradePolicy.worldEpoch === worldEpoch)
    return corp.inFlightTradePolicy;
  return { turn, worldEpoch, blockedIds: [...(corp.blockedTradeCorporationIds ?? [])] };
}
