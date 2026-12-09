import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import { isTurnProcessingNow } from "@/lib/turn/processingLock";
import { errorResponse } from "@/lib/api/errors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/**
 * Reject a player mutation while a live turn lock is processing snapshots of
 * the same economy. Stale locks do not block play.
 */
export async function rejectDuringTurn(db: Db): Promise<NextResponse | null> {
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: {
        isProcessing: 1,
        processingKind: 1,
        processingHeartbeatAt: 1,
        processingStartedAt: 1,
        updatedAt: 1,
      },
    }
  );

  if (gameState?.processingKind === "stockTaxMigration")
    return errorResponse(409, "Stock holding maintenance is in progress, try again shortly.", {
      code: "maintenance_in_progress",
    });
  if (gameState?.processingKind === "economyReset")
    return errorResponse(409, "Economy maintenance is in progress, try again shortly.", {
      code: "maintenance_in_progress",
    });
  if (!gameState || !isTurnProcessingNow(gameState)) return null;

  return errorResponse(409, "The game is processing this turn, try again shortly.", {
    code: "turn_processing",
  });
}
