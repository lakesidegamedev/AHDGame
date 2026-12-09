import { NextResponse } from "next/server";
import { getGameState } from "@/lib/gameState";
import { logRequest } from "@/lib/api/requestLog";
import { requireCron } from "@/lib/api/requireCron";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { applyPriceMultipliers } from "@/lib/corporations/applyPriceMultipliers";
import { logger } from "@/lib/observability/logger";
import { getProcessingLockState } from "@/lib/turn/processingLock";

// GET /api/cron/price-update
// Manual invocation only: price multipliers now run via stock-exchange-refresh.
// Auth: requireCron
export async function GET(req: Request) {
  const start = Date.now();
  try {
    if (!requireCron(req)) {
      logRequest("GET", "/api/cron/price-update", 401, Date.now() - start);
      return errorResponse(401, "Unauthorized");
    }

    const gameState = await getGameState();
    if (!gameState?.isActive) {
      return NextResponse.json({ skipped: true, message: "Turn system is paused" });
    }
    if (gameState.isProcessing) {
      // Mirrors the in-process cron: stale lock means no real turn in flight,
      // so the refresh must proceed instead of dead-ending.
      const lockState = getProcessingLockState(gameState);
      if (!lockState.isStale) {
        return NextResponse.json({ skipped: true, message: "Turn in progress" });
      }
      logger.warn("cron/price-update", "Stale processing lock detected. Proceeding with refresh.", {
        lastTouch: lockState.lastTouch?.toISOString() ?? null,
      });
    }

    const { updated, pulseCount } = await applyPriceMultipliers();

    const durationMs = Date.now() - start;
    logRequest("GET", "/api/cron/price-update", 200, durationMs);
    logger.info("cron/price-update", "Updated prices", { updated, pulseCount, durationMs });
    return NextResponse.json({ updated, pulseCount });
  } catch (error) {
    logger.warn("cron/price-update", "Failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return handleRouteError(error);
  }
}
