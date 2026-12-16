import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { logRequest } from "@/lib/api/requestLog";
import { requireCron } from "@/lib/api/requireCron";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { applyPriceMultipliers } from "@/lib/corporations/applyPriceMultipliers";
import { logger } from "@/lib/observability/logger";
import { withSubhourAdmission } from "@/lib/turn/subhour/admission";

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

    const db = await getDb();
    const result = await withSubhourAdmission(
      "priceUpdate",
      new Date(start),
      db,
      ({ db, currentTurn }) => applyPriceMultipliers(db, { currentTurn })
    );
    if (!result) {
      const state = await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { isActive: 1, isProcessing: 1 } }
      );
      return NextResponse.json({
        skipped: true,
        message: !state?.isActive
          ? "Turn system is paused"
          : state.isProcessing
            ? "Turn in progress"
            : "Price update slot unavailable",
      });
    }

    const { updated, pulseCount } = result;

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
