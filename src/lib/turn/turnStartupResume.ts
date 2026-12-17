/**
 * Immediate startup recovery for a turn lock explicitly abandoned by a prior
 * worker (for example during a graceful deploy drain). Without this, the newly
 * booted worker waits up to 5 minutes for the next stuck-lock sweep before
 * resuming the paused turn.
 */
import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { logger } from "@/lib/observability/logger";

export type StartupResumeLockView = Pick<
  GameState,
  | "isActive"
  | "isProcessing"
  | "processingKind"
  | "processingAbandonedAt"
  | "processingHoldReason"
  | "processingTargetTurn"
  | "processingPhase"
>;

export function shouldResumeAbandonedTurnOnStartup(
  state: Partial<StartupResumeLockView> | null | undefined
): boolean {
  if (!state) return false;
  if (state.isActive !== true) return false;
  if (state.isProcessing !== true) return false;
  if (state.processingKind !== "turn") return false;
  if (state.processingAbandonedAt == null) return false;
  if (state.processingHoldReason) return false;
  return true;
}

export async function resumeAbandonedTurnOnStartup(input: {
  db: Db;
  processTurn: () => Promise<{ success: boolean; turn: number; message: string }>;
  isStopping?: () => boolean;
}): Promise<boolean> {
  if (input.isStopping?.()) return false;
  const state = await gameStateCollection(input.db).findOne(
    { _id: "current" },
    {
      projection: {
        isActive: 1,
        isProcessing: 1,
        processingKind: 1,
        processingAbandonedAt: 1,
        processingHoldReason: 1,
        processingTargetTurn: 1,
        processingPhase: 1,
      },
    }
  );
  if (!shouldResumeAbandonedTurnOnStartup(state) || input.isStopping?.()) return false;

  logger.warn("Turn Worker", "Abandoned turn lock detected on startup; resuming immediately", {
    targetTurn: state?.processingTargetTurn ?? null,
    phase: state?.processingPhase ?? null,
    abandonedAt: state?.processingAbandonedAt ?? null,
  });

  const result = await input.processTurn();
  logger.info("Turn Worker", "Startup abandoned-turn resume finished", {
    success: result.success,
    turn: result.turn,
    message: result.message,
  });
  return true;
}
